# DevOps Guide

**System:** Promptly Backend
**Target:** Docker containers on AWS ECS Fargate, Neon PostgreSQL, ElastiCache Redis, S3
**Related documents:** [BRS](./BRS.md) · [SRS](./SRS.md) · [HLD](./HLD.md) · [LLD](./LLD.md) · [API](./API.md) · [Project Guide](./PROJECT_GUIDE.md) · [Project Startup](./PROJECT_STARTUP.md)

---

## 1. Environments

| Environment | Purpose | Compute | Database | Domain |
|---|---|---|---|---|
| **local** | Development | Docker Compose | Neon dev branch or local Postgres | `localhost:8080` |
| **preview** | One per pull request | 1 Fargate task | Neon branch from `staging`, auto-deleted | `pr-<n>.api.promptly.dev` |
| **staging** | Pre-production, provider sandboxes | 2 tasks | Neon `staging` branch | `api.staging.promptly.app` |
| **production** | Live | 2–10 tasks, multi-AZ | Neon `main` branch | `api.promptly.app` |

Neon's branching is the reason previews are cheap: a pull request gets a real
database with real data shape in a couple of seconds, and the branch dies with the
pull request. That capability is why Neon was chosen over RDS
([HLD §6.1](./HLD.md#61-store-selection)).

**Provider credentials by environment:** local, preview and staging use sandbox
keys for all four gateways. Only production uses live keys, and they exist only in
the production Secrets Manager path.

---

## 2. Container image

### 2.1 Dockerfile

```dockerfile
# ---------- deps ----------
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---------- build ----------
FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate && npm run build

# ---------- production deps ----------
FROM node:20-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npx prisma generate

# ---------- runtime ----------
FROM node:20-alpine AS runtime
RUN apk add --no-cache tini && addgroup -g 1001 nodejs && adduser -S -u 1001 -G nodejs promptly
WORKDIR /app
ENV NODE_ENV=production

COPY --from=prod-deps --chown=promptly:nodejs /app/node_modules ./node_modules
COPY --from=build     --chown=promptly:nodejs /app/dist          ./dist
COPY --from=build     --chown=promptly:nodejs /app/prisma        ./prisma
COPY --chown=promptly:nodejs package.json ./

USER promptly
EXPOSE 8080

# tini reaps zombies and forwards SIGTERM, so graceful shutdown actually works
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:8080/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
```

Notes that matter:

- **Non-root.** The process cannot write to its own image.
- **`prisma generate` in both build and prod-deps stages.** The client is
  platform-specific; generating it against the runtime's `node_modules` avoids a
  binary-target mismatch at boot.
- **`tini` as PID 1.** Without an init, Node receives `SIGTERM` as PID 1 and the
  default handler does not run — draining would never happen.
- Target image size ≈ 180 MB.

### 2.2 `.dockerignore`

```
node_modules
dist
.git
.env*
*.md
tests
coverage
.github
```

### 2.3 Graceful shutdown

```ts
// src/server.ts
const server = app.listen(env.PORT);

async function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  server.close();                       // stop accepting new connections
  await queue.close();                  // let in-flight jobs finish
  await prisma.$disconnect();
  await redis.quit();
  setTimeout(() => process.exit(1), 30_000).unref();   // hard stop if drain stalls
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT',  () => void shutdown('SIGINT'));
```

ECS sends `SIGTERM`, waits `stopTimeout` (set to 40 s, comfortably above the 30 s
hard stop), then `SIGKILL`. The ALB deregistration delay is 30 s so no request is
routed to a draining task.

---

## 3. Local development

### 3.1 `docker-compose.yml`

```yaml
services:
  api:
    build: { context: ., dockerfile: docker/Dockerfile, target: build }
    command: npm run dev
    ports: ["8080:8080"]
    env_file: [.env]
    volumes:
      - ./src:/app/src
      - ./prisma:/app/prisma
    depends_on:
      postgres: { condition: service_healthy }
      redis:    { condition: service_healthy }

  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: promptly
      POSTGRES_PASSWORD: promptly
      POSTGRES_DB: promptly
    ports: ["5432:5432"]
    volumes: ["pgdata:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U promptly"]
      interval: 5s
      retries: 10

  redis:
    image: redis:7-alpine
    ports: ["6379:6379"]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      retries: 10

  mailhog:
    image: mailhog/mailhog
    ports: ["1025:1025", "8025:8025"]   # SMTP, web UI

volumes:
  pgdata:
```

Local Postgres rather than a Neon branch is the default so development works
offline and tests are fast. `DATABASE_URL` and `DIRECT_URL` point at the same
local instance; only deployed environments distinguish pooled from direct.

Startup instructions are in [PROJECT_STARTUP.md](./PROJECT_STARTUP.md).

---

## 4. CI/CD

### 4.1 Pipeline

```
push / PR
   │
   ├── lint ────────── eslint, prettier, tsc --noEmit
   ├── unit ────────── vitest, coverage gate 80% (95% payments/auth/entitlements)
   ├── integration ─── Testcontainers Postgres + Redis, migrations, full suite
   ├── contract ────── responses parsed against payments-web's own Zod schemas
   ├── security ────── npm audit, Trivy image scan, gitleaks
   └── build ───────── docker build, push to ECR (on main / release only)
                            │
                    ┌───────┴────────┐
                 staging          production
                    │                 │
          migrate (ECS task)    manual approval
                    │                 │
          deploy + smoke        migrate (ECS task)
                                      │
                            blue/green + circuit breaker
                                      │
                            smoke, then auto-rollback on failure
```

### 4.2 Deploy workflow

```yaml
# .github/workflows/deploy.yml
name: deploy
on:
  push: { branches: [main] }

permissions: { id-token: write, contents: read }   # OIDC — no long-lived AWS keys

jobs:
  test:
    uses: ./.github/workflows/test.yml

  build:
    needs: test
    runs-on: ubuntu-latest
    outputs: { image: ${{ steps.push.outputs.image }} }
    steps:
      - uses: actions/checkout@v4
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE }}
          aws-region: ap-south-1
      - uses: aws-actions/amazon-ecr-login@v2
        id: ecr
      - id: push
        run: |
          IMAGE=${{ steps.ecr.outputs.registry }}/promptly-backend:${{ github.sha }}
          docker build -f docker/Dockerfile -t $IMAGE .
          docker push $IMAGE
          echo "image=$IMAGE" >> $GITHUB_OUTPUT

  migrate:
    needs: build
    runs-on: ubuntu-latest
    steps:
      # A standalone task, not a container entrypoint: two starting tasks must
      # never race each other running migrations.
      - run: |
          aws ecs run-task \
            --cluster promptly-staging \
            --task-definition promptly-migrate \
            --overrides '{"containerOverrides":[{"name":"migrate","command":["npx","prisma","migrate","deploy"]}]}' \
            --launch-type FARGATE --network-configuration "$NETWORK" \
            --query 'tasks[0].taskArn' --output text | xargs -I{} \
            aws ecs wait tasks-stopped --cluster promptly-staging --tasks {}

  deploy:
    needs: migrate
    runs-on: ubuntu-latest
    steps:
      - run: |
          aws ecs update-service --cluster promptly-staging \
            --service promptly-api --task-definition promptly-api --force-new-deployment
          aws ecs wait services-stable --cluster promptly-staging --services promptly-api
      - name: smoke
        run: |
          curl -fsS https://api.staging.promptly.app/api/v1/health/ready
          curl -fsS "https://api.staging.promptly.app/api/v1/prompts?pageSize=1" | jq -e '.items | length >= 0'
```

### 4.3 Migration strategy — expand and contract

Migrations run **before** the new task set takes traffic, which means the old
version briefly runs against the new schema. Every migration must therefore be
backward compatible with the version it is replacing:

| Change | How |
|---|---|
| Add a column | Nullable or with a default. Never `NOT NULL` without a default in one step. |
| Drop a column | Two releases: stop writing it, ship; drop it, ship. |
| Rename | Add new → dual-write → backfill → switch reads → stop writing old → drop. Four releases, never one. |
| Add an index | `CREATE INDEX CONCURRENTLY` in a hand-written migration, outside a transaction. |
| Add `NOT NULL` | Add nullable → backfill in batches → add a `NOT VALID` check → `VALIDATE CONSTRAINT` → set `NOT NULL`. |

A migration that locks `prompts` or `payments` for more than a second is a
production incident. Long backfills run as a separate one-off task, never inside
`migrate deploy`.

---

## 5. AWS infrastructure

```
                          Route 53
                             │
              ┌──────────────┴───────────────┐
              ▼                              ▼
        CloudFront                    ALB (TLS, WAF)
              │                              │
              ▼                              ▼
        S3 (SPA bundle)          ECS Fargate — promptly-api
                                     desired 2, min 2, max 10
                                     multi-AZ, private subnets
                                             │
      ┌──────────────┬───────────────┬───────┴────────┬──────────────────┐
      ▼              ▼               ▼                ▼                  ▼
  Neon Postgres  ElastiCache    S3 receipts    Secrets Manager    CloudWatch
  (external)     Redis          (versioned)                       Logs/Metrics
                                                                       │
                          ECS Scheduled Tasks ──────────────────────────┘
                          · reconciliation   every 15 min
                          · expire-carts     daily 03:00 IST
                          · expire-payments  hourly
```

### 5.1 Networking

| Component | Placement | Ingress |
|---|---|---|
| ALB | Public subnets | 443 from the internet, 80 → 301 |
| ECS tasks | Private subnets | 8080 from the ALB security group only |
| Redis | Private subnets | 6379 from the task security group only |
| NAT Gateway | Public | Egress for provider APIs, Neon, S3 |
| VPC endpoints | — | S3, Secrets Manager, ECR, CloudWatch — keeps that traffic off the NAT |

Neon is external to the VPC and reached over TLS through the NAT. Where the plan
supports it, Neon's IP allowlist is restricted to the NAT Gateway's Elastic IPs.

### 5.2 Task definition (essentials)

```json
{
  "family": "promptly-api",
  "requiresCompatibilities": ["FARGATE"],
  "networkMode": "awsvpc",
  "cpu": "1024",
  "memory": "2048",
  "runtimePlatform": { "cpuArchitecture": "ARM64", "operatingSystemFamily": "LINUX" },
  "containerDefinitions": [{
    "name": "api",
    "image": "<account>.dkr.ecr.ap-south-1.amazonaws.com/promptly-backend:<sha>",
    "portMappings": [{ "containerPort": 8080, "protocol": "tcp" }],
    "environment": [
      { "name": "NODE_ENV", "value": "production" },
      { "name": "AWS_REGION", "value": "ap-south-1" }
    ],
    "secrets": [
      { "name": "DATABASE_URL",           "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/database:url::" },
      { "name": "DIRECT_URL",             "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/database:direct::" },
      { "name": "REDIS_URL",              "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/redis:url::" },
      { "name": "JWT_PRIVATE_KEY",        "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/jwt:private::" },
      { "name": "JWT_PUBLIC_KEY",         "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/jwt:public::" },
      { "name": "STRIPE_SECRET_KEY",      "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/stripe:secret::" },
      { "name": "STRIPE_WEBHOOK_SECRET",  "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/stripe:webhook::" },
      { "name": "RAZORPAY_KEY_SECRET",    "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/razorpay:secret::" },
      { "name": "PAYPAL_CLIENT_SECRET",   "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/paypal:secret::" },
      { "name": "CASHFREE_SECRET_KEY",    "valueFrom": "arn:aws:secretsmanager:…:promptly/prod/cashfree:secret::" }
    ],
    "logConfiguration": {
      "logDriver": "awslogs",
      "options": {
        "awslogs-group": "/ecs/promptly-api",
        "awslogs-region": "ap-south-1",
        "awslogs-stream-prefix": "api"
      }
    },
    "stopTimeout": 40
  }]
}
```

ARM64 (Graviton) is roughly 20% cheaper for the same throughput and every
dependency here has an arm64 build.

### 5.3 Autoscaling

| Policy | Metric | Target |
|---|---|---|
| Target tracking | `ECSServiceAverageCPUUtilization` | 60% |
| Target tracking | ALB `RequestCountPerTarget` | 800 / min |
| Scale-out cooldown | | 60 s |
| Scale-in cooldown | | 300 s |
| Min / max | | 2 / 10 |

Minimum 2 is not redundancy theatre: with one task, an ECS deployment or an AZ
event is an outage, and cold-start latency lands on real checkout traffic.

**Scale-out interacts with the database.** Every new task opens connections, so
the ceiling in §6.2 must be checked whenever `max` changes.

### 5.4 Blue/green deployment

```json
{
  "deploymentConfiguration": {
    "maximumPercent": 200,
    "minimumHealthyPercent": 100,
    "deploymentCircuitBreaker": { "enable": true, "rollback": true }
  }
}
```

The circuit breaker rolls back automatically when the new task set fails to
stabilise. Combined with expand/contract migrations, a rollback is genuinely safe:
the old code still runs against the new schema.

---

## 6. Data infrastructure

### 6.1 Neon PostgreSQL

| Setting | Value |
|---|---|
| Version | PostgreSQL 16 |
| Region | `ap-south-1` (co-located with ECS) |
| Branches | `main` (prod), `staging`, ephemeral per pull request |
| Autoscaling | 0.5–4 CU production, 0.25–1 CU staging |
| Suspend | Disabled in production (cold starts on the checkout path are unacceptable); enabled in preview |
| PITR | 7 days production, 1 day staging |

Two connection strings, and the distinction matters:

```
DATABASE_URL = postgresql://…@ep-xxx-pooler.ap-south-1.aws.neon.tech/promptly?sslmode=require&pgbouncer=true&connection_limit=10&pool_timeout=20
DIRECT_URL   = postgresql://…@ep-xxx.ap-south-1.aws.neon.tech/promptly?sslmode=require
```

`DATABASE_URL` is the **pooled** host, used at runtime. `DIRECT_URL` is the direct
host, used only by `prisma migrate`, which needs session-level features that
PgBouncer's transaction pooling does not provide.

### 6.2 Database connections

The first bottleneck this system will hit is connection count, not CPU
([HLD §11](./HLD.md#11-scalability-and-capacity)). The arithmetic is fixed
policy, not a guideline:

```
connection_limit per task        10
max tasks (autoscaling ceiling)  10
scheduled tasks                   3
──────────────────────────────────────
peak connections                103
Neon pooled ceiling (4 CU)     ~450
headroom                          4×
```

**Raising the autoscaling ceiling requires re-checking this table.** An alert
fires at 70% of the pooled ceiling.

### 6.3 Redis

| Setting | Value |
|---|---|
| Engine | Redis 7, ElastiCache |
| Node | `cache.t4g.small`, single node with automatic failover in production |
| Eviction | `allkeys-lru` |
| Encryption | In transit and at rest |
| Auth | AUTH token in Secrets Manager |

Key namespaces:

| Prefix | Contents | TTL |
|---|---|---|
| `rl:*` | Rate-limit counters | window |
| `prompt:v1:*` | Cached listings | 300 s |
| `lock:*` | Reconciliation locks | 30 s |
| `otp:*` | OTP throttles | 1 h |
| `bull:*` | PDF and email queues | job-scoped |

**Nothing in Redis is a source of truth for money.** A total Redis loss degrades
throughput and disables rate limiting; it cannot lose a payment, an entitlement or
a receipt (SRS NFR-2.4).

### 6.4 S3 — receipts

```
s3://promptly-receipts-prod/
  receipts/2026/AIP-2026-0007.pdf
```

| Setting | Value |
|---|---|
| Versioning | Enabled |
| Encryption | SSE-S3 (AES256) |
| Public access | Fully blocked; served only via 5-minute presigned URLs |
| Lifecycle | Standard 90 days → Standard-IA → Glacier Instant at 1 year |
| Retention | 7 years, Object Lock in governance mode |
| Replication | Cross-region to `ap-southeast-1` |

---

## 7. Third-party operations

| Service | Purpose | Secret path | Notes |
|---|---|---|---|
| Stripe | Cards | `promptly/prod/stripe` | Webhook → `/api/v1/webhooks/stripe`; rotate the signing secret annually |
| Razorpay | UPI, netbanking, cards (INR) | `promptly/prod/razorpay` | Webhook → `/api/v1/webhooks/razorpay` |
| PayPal | International | `promptly/prod/paypal` | Webhook id, not a shared secret |
| Cashfree | UPI, wallets (INR) | `promptly/prod/cashfree` | Webhook signature includes a timestamp — reject skew > 5 min |
| Google Identity | Sign-in | `promptly/prod/google` | Only the client id is needed; no secret for ID-token verification |
| Email provider | Verification, receipts | `promptly/prod/email` | SPF, DKIM, DMARC on the sending domain |
| SMS provider | OTP | `promptly/prod/sms` | India DLT registration required for transactional SMS |

**Webhook endpoints must be registered in each provider's dashboard per
environment.** A staging webhook pointing at production is a way to settle
payments that never happened; the URLs are part of the environment checklist in
[PROJECT_STARTUP.md](./PROJECT_STARTUP.md).

---

## 8. Observability

### 8.1 Logging

Structured JSON to stdout, collected by `awslogs`. Every line carries
`requestId`, and `userId` when known.

```json
{"level":"info","time":"2026-08-15T09:24:31.882Z","requestId":"0f9c2a8e-…","userId":"7a2b…",
 "method":"POST","path":"/api/v1/payments/razorpay/orders","status":201,"durationMs":842,
 "gateway":"razorpay","orderId":"9c31e6b2-…"}
```

Redaction is applied at the logger, not at call sites: `promptText`, passwords,
tokens, OTP codes and provider secrets never reach a log line
([LLD §5.2](./LLD.md#52-log-redaction)). Retention is 30 days hot in CloudWatch,
then S3 archive for a year.

### 8.2 Metrics

| Metric | Type | Dimensions |
|---|---|---|
| `http.request.duration` | histogram | route, status |
| `payment.transition` | counter | gateway, from, to |
| `payment.success_rate` | gauge | gateway |
| `webhook.received` / `webhook.signature_failed` | counter | gateway |
| `entitlement.check` | counter | outcome (granted/denied) |
| `db.pool.active` / `db.pool.waiting` | gauge | — |
| `reconciliation.backlog` | gauge | — |
| `receipt.issued` | counter | — |

### 8.3 Alerts

| Alert | Condition | Severity |
|---|---|---|
| Payment success rate drop | < 90% over 15 min, any gateway | **P1 — page** |
| Webhook signature failures | > 5 in 5 min | **P1 — page** (forgery or a rotated secret) |
| Amount mismatch on settlement | any | **P1 — page** |
| 5xx rate | > 1% over 5 min | **P1 — page** |
| DB pool saturation | active > 70% of ceiling | **P2** |
| Reconciliation backlog | > 50 payments | **P2** |
| Entitlement denials spike | > 100/min | **P2** (extraction attempt) |
| Payments expired unsettled | any | **P2** |
| Receipt PDF failures | > 3 in 15 min | **P3** |
| Redis unavailable | connection failures | **P3** (degrades, does not break money) |

### 8.4 Tracing

OpenTelemetry, spanning HTTP → service → Prisma → provider call. Payment traces
carry `paymentId` and `orderId` so a support ticket quoting a request id can be
followed from the browser through to the provider dashboard.

---

## 9. Backup and disaster recovery

| Objective | Target |
|---|---|
| RPO | ≤ 5 minutes |
| RTO | ≤ 1 hour |

| Asset | Mechanism | Retention |
|---|---|---|
| Postgres | Neon PITR | 7 days |
| Postgres | Nightly `pg_dump` to S3, cross-region | 30 days |
| Receipts | S3 versioning + cross-region replication | 7 years |
| Secrets | Secrets Manager versioning | 90 days |
| Images | ECR, immutable tags | 90 days |
| IaC | Terraform state in S3 with DynamoDB locking | indefinite |

**Restore drill — quarterly, and it is a real drill:** restore the previous night's
dump into a fresh Neon branch, point a staging task set at it, run the smoke suite,
record the wall-clock time. A backup that has never been restored is a hypothesis.

### 9.1 Runbook — provider outage

1. Alert fires: payment success rate for one gateway drops.
2. Confirm on the provider's status page.
3. Remove the gateway from `ENABLED_GATEWAYS` in Secrets Manager and force a new
   deployment. The registry drops it, `/checkout/session` stops offering its
   methods, and buyers are routed to the others without a code change.
4. Reconciliation continues resolving in-flight payments on the failed gateway.
5. Restore the gateway when the provider recovers; re-run reconciliation manually.

### 9.2 Runbook — missed webhooks

1. Alert: reconciliation backlog > 50.
2. Check whether the provider's webhook endpoint is failing delivery in their
   dashboard.
3. Reconciliation already resolves these on its own; the manual step is only to
   force a sweep: run the `promptly-reconcile` task on demand.
4. Root-cause the delivery failure — usually a rotated signing secret or a WAF
   rule newly blocking the provider's IP range.

### 9.3 Runbook — suspected prompt-text leak

1. Alert: entitlement denials spike, or a report arrives.
2. Query `entitlement.check` logs grouped by `userId` for high-volume `granted`
   outcomes — a compromised account extracting a library.
3. Suspend the account (`UserStatus.SUSPENDED`) and revoke every session.
4. Confirm the `/prompts/:id/full` rate limit is in force and check whether any
   other route appears in the access logs returning large bodies.
5. Run the security sweep test against production's route table.

---

## 10. Security operations

| Control | Implementation |
|---|---|
| Secrets | AWS Secrets Manager, injected by ECS. Never in an image, a repo, or an environment file in version control. |
| Rotation | Database and JWT keys every 90 days; provider secrets annually or on staff change |
| JWT key rotation | Publish the new public key, sign with the new private key after one access-token TTL, retire the old |
| TLS | ACM certificates, TLS 1.2 minimum, auto-renewed |
| WAF | Managed rule sets, plus a rate rule at 2,000 req/5 min/IP |
| Image scanning | Trivy in CI (fails on critical) and ECR scan-on-push |
| Dependency scanning | `npm audit` in CI, Dependabot weekly |
| Secret scanning | gitleaks pre-commit and in CI |
| Least privilege | Task role may read only its own secret paths and write only the receipts bucket prefix |
| Audit | CloudTrail on, log file validation enabled |
| Access | AWS SSO; no IAM users; GitHub Actions authenticates via OIDC |

---

## 11. Cost estimate

Production, moderate load (~50k requests/day):

| Item | Configuration | Monthly (USD) |
|---|---|---|
| ECS Fargate | 2 × (1 vCPU, 2 GB) ARM64, 24/7 | ~55 |
| ALB | 1 + modest LCU | ~20 |
| Neon | 4 CU autoscaling, ~100 GB-hours | ~70 |
| ElastiCache | `cache.t4g.small` | ~25 |
| S3 | receipts + logs, < 50 GB | ~5 |
| CloudFront + S3 (SPA) | < 100 GB egress | ~12 |
| NAT Gateway | 1 AZ + data | ~35 |
| CloudWatch | logs, metrics, alarms | ~15 |
| Secrets Manager | ~10 secrets | ~4 |
| **Total** | | **≈ 240** |

Levers, in the order to pull them: NAT Gateway (VPC endpoints for S3 and ECR
remove most of its traffic), Fargate Spot for the scheduled tasks, Neon suspend on
non-production branches, and a shorter CloudWatch retention.

---

## 12. Operational checklists

### 12.1 Before the first production deploy

- [ ] Neon `main` branch created, PITR enabled, suspend disabled
- [ ] All secrets written to Secrets Manager under `promptly/prod/*`
- [ ] JWT RS256 keypair generated and stored (private key never leaves Secrets Manager)
- [ ] Live provider keys obtained; webhook URLs registered per provider
- [ ] Webhook signing secrets stored and verified with a test event from each dashboard
- [ ] `CORS_ORIGINS` set to the production SPA origin only
- [ ] `COOKIE_DOMAIN` set so `pm_refresh` and `pm_cart` reach the API
- [ ] Google OAuth client id configured with production origins
- [ ] S3 receipts bucket created, public access blocked, Object Lock on
- [ ] Alarms and on-call routing configured
- [ ] Migrations applied and verified on staging first
- [ ] Load test at 2× expected peak passed
- [ ] Restore drill completed and timed

### 12.2 Every deploy

- [ ] Migration is expand/contract compatible with the outgoing version
- [ ] `openapi.json` regenerated if any contract changed
- [ ] [API.md](./API.md) updated in the same pull request if any contract changed
- [ ] Staging smoke suite green
- [ ] Rollback plan confirmed (previous image tag noted)

### 12.3 Weekly

- [ ] Review payment success rate by gateway
- [ ] Review reconciliation backlog and any `expired_unsettled` payments
- [ ] Review webhook signature failures
- [ ] Review Dependabot and audit findings
- [ ] Check database connection headroom against §6.2

---

## 13. Render — the first deployment

§§5–6 describe where this service is *going*: ECS Fargate, Terraform, blue/green,
an S3 receipt archive. This section describes where it *is*, which is a single
Render service, because a marketplace that sells nothing does not need a
three-tier VPC to be on the internet. Nothing here contradicts §5; it precedes
it. When the traffic or the compliance story demands the AWS build, the Docker
image and the environment contract move across unchanged — that is what the
container boundary was for.

### 13.1 What Render runs

[`render.yaml`](./render.yaml) is a blueprint, and it declares exactly two things:

| Service | What it is | Why here |
|---|---|---|
| `promptly-api` | A native Node service — `npm ci && npx prisma generate && npm run build`, started as `node dist/server.js`, health-checked at `/api/v1/health` | Render caches `node_modules` between deploys and ships nothing over the wire |
| `promptly-redis` | Managed Key Value, `allkeys-lru` | Rate limits, OTP challenges, idempotency records — all short-lived, all reconstructible |

Both sit in **Ohio**, because Neon's project is in `aws-us-east-2`. Putting the
API anywhere else would add a cross-country round trip to every query for no
reason at all.

**Render does not use `docker/Dockerfile`.** The image is still the artifact for
the AWS build of §5, it is still tested, and it is still the thing that makes
this a free choice rather than a fork — the environment contract is identical
either way. It is not used here because it is 699 MB that would be rebuilt and
pushed on every commit, against a native build that reuses its dependency cache.

**Postgres is not in the blueprint.** It is Neon, it lives outside Render, and
`DATABASE_URL` is pasted rather than generated. A blueprint that can create the
production database is a blueprint that can replace it.

### 13.2 The two URLs that must not be swapped

Neon gives out two hostnames that differ by six characters:

| Variable | Host | Used by |
|---|---|---|
| `DATABASE_URL` | `…-pooler.…` (PgBouncer) | The running application |
| `DIRECT_URL` | the same name without `-pooler` | Migrations only |

A migration takes a Postgres advisory lock and holds it across statements;
PgBouncer's transaction pooling hands each statement to a different backend, so
the lock is taken by one connection and released by nobody. Pointing both
variables at the pooler is the single most likely reason a first deploy hangs.

### 13.3 Migrations are not run by the deploy

`prisma` is a devDependency, and the deploy's job is to start the service, not
to reshape the database under it. Migrations run from a checkout that has dev
dependencies, before the deploy that needs them:

```bash
npx prisma migrate deploy    # reads DIRECT_URL
```

That ordering is the expand-and-contract discipline of §4.3 stated as a
procedure: the new schema must be live and backward-compatible *before* the new
code, so that rolling the code back is always a safe move.

### 13.4 Running with no payment gateway

`ENABLED_GATEWAYS` is empty in the blueprint, and that is a configuration, not a
gap. The launch catalogue is entirely `FREE`; nothing is for sale, so nothing
needs a provider. The registry ends up an empty map, `routableMethods` offers
nothing, and an attempt to pay for a paid prompt fails loudly with
`GatewayUnavailableError`.

Do **not** paste a placeholder key to fill the variable. `env.ts` validates key
prefixes at boot, so a fake `sk_` value moves the failure from startup — where
it is obvious and cheap — to the first real charge, where it is neither.

Turning payments on later is: add the real keys, add `stripe` to
`ENABLED_GATEWAYS`, redeploy. The service refuses to boot if a gateway is named
without its credentials, which is exactly the failure you want at that moment.

### 13.5 Variables Render asks for

Everything marked `sync: false` in the blueprint is prompted for once when the
blueprint is created and stored by Render, never by this repository:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Neon pooled connection string |
| `DIRECT_URL` | Neon unpooled connection string |
| `JWT_PRIVATE_KEY` | RS256 private key PEM — generated once, pasted once, never committed |
| `JWT_PUBLIC_KEY` | the matching public PEM |
| `CORS_ORIGINS` | the SPA origin, exactly; no wildcard, no localhost |

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt.key
openssl rsa -in jwt.key -pubout -out jwt.pub
```

`REDIS_URL` is wired by Render from the Redis service and is never typed by hand.

### 13.6 What this deployment does not have

Stated plainly so nobody assumes otherwise: no CDN, no WAF, no blue/green, no
autoscaling beyond the instance plan, no S3 receipt archive, and no staging
environment. Receipts are rendered from the database on demand, so their absence
from S3 costs retention, not correctness. Each of these is §§5–8 work, and each
is a deliberate later step rather than an oversight.
