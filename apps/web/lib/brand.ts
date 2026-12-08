/** How a developer's project presents itself on the approve page. */
export interface Brand {
  readonly name: string;
  readonly logo: string | null;
  readonly color: string | null;
  readonly tenzro_line: boolean;
}

/** The project's brand for the site that asked, or null: then only the site's address shows. */
export async function readBrand(base: string, pk: string, origin: string): Promise<Brand | null> {
  try {
    const res = await fetch(`${base}/brand?pk=${encodeURIComponent(pk)}&origin=${encodeURIComponent(origin)}`);
    if (!res.ok) return null;
    const b = (await res.json()) as Brand;
    return {
      name: String(b.name).slice(0, 80),
      logo: typeof b.logo === 'string' && b.logo.startsWith('data:image/') ? b.logo : null,
      color: typeof b.color === 'string' && /^#[0-9a-f]{6}$/.test(b.color) ? b.color : null,
      tenzro_line: b.tenzro_line !== false,
    };
  } catch {
    return null;
  }
}
