/** Stable public URL, separate from character configuration and game metadata. */
export const skinAssetUrl = (id: string) => '/api/skin-studio/assets/' + id;
/** Which sheets an outfit has: walking only, or also a ride, drive or hover sheet. */
export const skinManifestUrl = (id: string) => skinAssetUrl(id) + '/manifest';
export const skinMountUrl = (id: string) => skinAssetUrl(id) + '/mount';
