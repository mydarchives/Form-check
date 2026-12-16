// Inside the iPhone app (Capacitor), links with `download` do nothing, so files are
// written to the app's cache folder and handed to the iOS share sheet, which offers
// "Save Video" (to Photos), "Save to Files", AirDrop, Messages and so on.
// In a normal browser none of this is used.

const cap = () => globalThis.Capacitor;
export const isNativeApp = () => !!cap()?.isNativePlatform?.();

const CHUNK = 3 * 1024 * 1024; // multiple of 3, so each piece base64-encodes without padding

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Write a Blob to the cache folder (in pieces, so a big video doesn't need one huge
// string), then open the share sheet with it.
export async function shareFile(blob, name, title = "Form Check") {
  const { Filesystem, Share } = cap().Plugins;
  const path = `exports/${name}`;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  for (let i = 0; i < bytes.length || i === 0; i += CHUNK) {
    const data = base64(bytes.subarray(i, i + CHUNK));
    const opts = { path, data, directory: "CACHE", recursive: true };
    await (i === 0 ? Filesystem.writeFile(opts) : Filesystem.appendFile(opts));
    if (bytes.length === 0) break;
  }
  const { uri } = await Filesystem.getUri({ path, directory: "CACHE" });
  try {
    await Share.share({ title, files: [uri] });
  } catch (e) {
    if (!/cancel/i.test(e?.message || "")) throw e; // closing the share sheet is not an error
  }
}
