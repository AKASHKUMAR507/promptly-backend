/**
 * The mock server's prompt table.
 *
 * This file stands in for a database row set, not for app state. It lives under
 * `src/test/` precisely so that no application module can import it: the full
 * `promptText` must never be reachable from the client bundle. Handlers read
 * from here and decide what a given request is entitled to see.
 */
export interface CatalogueRow {
  id: string;
  title: string;
  category: string;
  /**
   * Free or paid — the one key the whole product hangs off.
   *
   * Every row is `free` for the launch catalogue: the gallery gives its prompts
   * away and the purchase path sits behind them, complete and unexercised.
   * Flipping a row to `paid` is the whole change needed to start selling it.
   */
  access: 'free' | 'paid';
  /**
   * The price this prompt carries **when it is sold**. A free row keeps its
   * figure here rather than losing it to a zero: it is what the prompt is worth,
   * not what is being charged today. The seed writes 0 to the database for a
   * free row, because `prompts_access_price` refuses any other combination.
   */
  priceMinor: number;
  creator: string;
  outputType: 'image' | 'video' | 'gif';
  aspect: '3/4' | '1/1' | '4/3' | '2/3' | '16/9' | '9/16';
  model: string;
  tokens: number;
  promptText: string;
}

export const PROMPT_CATALOGUE: readonly CatalogueRow[] = [
  { id: '1', title: 'Moss-covered forest ravine at dawn', category: 'Nature', access: 'free', priceMinor: 54900, creator: 'Iris Kwan', outputType: 'image', aspect: '3/4', model: 'Midjourney v6', tokens: 212, promptText: 'A narrow ravine deep in an old-growth forest, moss climbing every surface, thin shafts of dawn light cutting through fog, a shallow creek reflecting green light, shot on 35mm, hyper-detailed texture, cool color grade.' },
  { id: '2', title: 'Executive portrait, soft studio key light', category: 'Professional', access: 'free', priceMinor: 84900, creator: 'Marcus Odei', outputType: 'image', aspect: '1/1', model: 'DALL·E 4', tokens: 180, promptText: 'Half-length portrait of a confident executive in a charcoal suit, soft single key light from the left, seamless grey backdrop, shallow depth of field, editorial retouching, calm expression, 85mm lens look.' },
  { id: '3', title: 'Mid-century living room, golden hour', category: 'House', access: 'free', priceMinor: 64900, creator: 'Sana Ferro', outputType: 'image', aspect: '4/3', model: 'Midjourney v6', tokens: 198, promptText: 'A sunlit mid-century modern living room, walnut furniture, low-slung sofa in mustard fabric, large windows with golden hour light, potted fig tree, warm film grain, architectural digest style.' },
  { id: '4', title: 'Studio headshot, direct gaze', category: 'Person', access: 'free', priceMinor: 44900, creator: 'Iris Kwan', outputType: 'image', aspect: '3/4', model: 'DALL·E 4', tokens: 150, promptText: 'Close-up studio headshot of a young woman, direct gaze, freckles visible, natural makeup, soft window light, neutral beige backdrop, shot on medium format, true-to-life skin texture.' },
  { id: '5', title: 'Red fox leaping through fresh snow', category: 'Animal', access: 'free', priceMinor: 74900, creator: 'Petra Voss', outputType: 'gif', aspect: '1/1', model: 'Runway Gen-4', tokens: 240, promptText: 'A red fox mid-leap over deep fresh snow in a birch forest, slow motion, snow spraying from its paws, overcast winter light, shallow focus, wildlife documentary style, looping seamlessly.' },
  { id: '6', title: 'Fractured geometry in liquid chrome', category: 'Abstract', access: 'free', priceMinor: 54900, creator: 'Devon Ray', outputType: 'video', aspect: '16/9', model: 'Runway Gen-4', tokens: 205, promptText: 'Abstract liquid chrome surface fracturing into sharp geometric shards, slow camera drift, studio lighting with hard specular highlights, dark void background, 4 second loop, cinematic render.' },
  { id: '7', title: 'Fresh pasta dusted with flour', category: 'Food', access: 'free', priceMinor: 44900, creator: 'Sana Ferro', outputType: 'image', aspect: '4/3', model: 'Midjourney v6', tokens: 165, promptText: 'Overhead shot of fresh pasta dough rolled and cut, dusted generously with flour, wooden countertop, natural side light, shallow depth of field, editorial food photography, warm tones.' },
  { id: '8', title: 'Brutalist concrete facade, harsh noon light', category: 'Architecture', access: 'free', priceMinor: 64900, creator: 'Devon Ray', outputType: 'image', aspect: '2/3', model: 'Midjourney v6', tokens: 190, promptText: 'A brutalist concrete building facade under harsh midday sun, deep shadow lines from geometric overhangs, monochrome palette, wide angle, high contrast architectural photography, no people.' },
  { id: '9', title: 'Minimalist ceramic vase on plinth', category: 'Product', access: 'free', priceMinor: 34900, creator: 'Marcus Odei', outputType: 'image', aspect: '1/1', model: 'DALL·E 4', tokens: 140, promptText: 'A single matte ceramic vase in warm terracotta, centered on a pale plinth, soft diffused studio light, subtle shadow, plain seamless background, product photography, clean commercial look.' },
  { id: '10', title: 'Floating city above storm clouds', category: 'Fantasy', access: 'free', priceMinor: 99900, creator: 'Petra Voss', outputType: 'image', aspect: '3/4', model: 'Midjourney v6', tokens: 260, promptText: 'A floating stone city suspended above churning storm clouds, waterfalls pouring off its edges into the void, dramatic golden light breaking through, matte painting style, epic scale, highly detailed.' },
  { id: '11', title: 'Fern fronds unfurling in macro', category: 'Nature', access: 'free', priceMinor: 34900, creator: 'Iris Kwan', outputType: 'gif', aspect: '9/16', model: 'Runway Gen-4', tokens: 175, promptText: 'Extreme macro of a fern frond slowly unfurling in timelapse, soft diffused greenhouse light, shallow focus, dew droplets visible, gentle looping motion, botanical documentary aesthetic.' },
  { id: '12', title: 'Boardroom negotiation, candid moment', category: 'Professional', access: 'free', priceMinor: 54900, creator: 'Marcus Odei', outputType: 'image', aspect: '4/3', model: 'DALL·E 4', tokens: 160, promptText: 'Candid wide shot of five professionals mid-discussion around a glass boardroom table, natural window light, muted corporate palette, documentary photojournalism style, unposed body language.' },
  { id: '13', title: 'Sunlit reading nook with linen chair', category: 'House', access: 'free', priceMinor: 44900, creator: 'Sana Ferro', outputType: 'image', aspect: '3/4', model: 'Midjourney v6', tokens: 170, promptText: 'A quiet reading nook with a linen armchair, stacked books on a low shelf, soft sheer curtains diffusing afternoon light, houseplant beside the window, warm neutral interior photography.' },
  { id: '14', title: 'Dancer mid-spin, long exposure trail', category: 'Person', access: 'free', priceMinor: 74900, creator: 'Devon Ray', outputType: 'video', aspect: '9/16', model: 'Runway Gen-4', tokens: 230, promptText: 'A contemporary dancer mid-spin in a dark studio, long exposure light trails following the fabric of her dress, single spotlight, slow motion capture, high contrast black background.' },
  { id: '15', title: 'Owl perched in blue hour fog', category: 'Animal', access: 'free', priceMinor: 64900, creator: 'Petra Voss', outputType: 'image', aspect: '2/3', model: 'Midjourney v6', tokens: 200, promptText: 'A barn owl perched on a mossy branch during blue hour, thin fog drifting through the forest, cool desaturated palette, telephoto compression, wildlife photography, quiet atmosphere.' },
  { id: '16', title: 'Ink dispersing in water, top light', category: 'Abstract', access: 'free', priceMinor: 44900, creator: 'Devon Ray', outputType: 'video', aspect: '1/1', model: 'Runway Gen-4', tokens: 190, promptText: 'Colored ink slowly dispersing in clear water, shot from above with a single top light, dark background, macro lens, slow motion, hypnotic swirling patterns, high frame rate capture.' },
  { id: '17', title: 'Charred vegetables on slate, top-down', category: 'Food', access: 'free', priceMinor: 34900, creator: 'Sana Ferro', outputType: 'image', aspect: '1/1', model: 'DALL·E 4', tokens: 145, promptText: 'Top-down shot of charred seasonal vegetables arranged on dark slate, drizzle of olive oil, flaky salt, moody low-key lighting, rustic ceramic plate, restaurant menu photography style.' },
  { id: '18', title: 'Glass pavilion reflecting a quiet lake', category: 'Architecture', access: 'free', priceMinor: 84900, creator: 'Iris Kwan', outputType: 'image', aspect: '16/9', model: 'Midjourney v6', tokens: 215, promptText: 'A minimalist glass pavilion at the edge of a still lake, perfect mirror reflection, early morning mist, single figure barely visible inside, architectural photography, cool color palette.' },
  { id: '19', title: 'Leather weekender bag, studio flat lay', category: 'Product', access: 'free', priceMinor: 44900, creator: 'Marcus Odei', outputType: 'image', aspect: '4/3', model: 'DALL·E 4', tokens: 155, promptText: 'A tan leather weekender bag shot as a studio flat lay, soft top light, subtle brass hardware detail, neutral linen background, commercial product photography, clean and minimal.' },
  { id: '20', title: 'Bioluminescent creature deep-sea drift', category: 'Fantasy', access: 'free', priceMinor: 74900, creator: 'Petra Voss', outputType: 'gif', aspect: '1/1', model: 'Runway Gen-4', tokens: 245, promptText: 'A translucent bioluminescent creature drifting through the deep sea, glowing blue-green patterns pulsing along its body, near-total darkness, particulate matter catching light, slow looping drift.' },
];
