import { pathToFileURL } from 'node:url';

// Site packages may be CommonJS or ES modules, even on the same grab pass.
export async function loadSiteConfig(file: string) {
    const loaded = await import(pathToFileURL(file).toString());
    return loaded.default || loaded;
}
