/** Marks a JPEG as a full 360° photo, so Google Photos, Facebook and others open it as a panorama. */
export function tagAs360(jpeg: Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  const xmp = `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:GPano="http://ns.google.com/photos/1.0/panorama/" GPano:UsePanoramaViewer="True" GPano:ProjectionType="equirectangular" GPano:PoseHeadingDegrees="0" GPano:FullPanoWidthPixels="${width}" GPano:FullPanoHeightPixels="${height}" GPano:CroppedAreaImageWidthPixels="${width}" GPano:CroppedAreaImageHeightPixels="${height}" GPano:CroppedAreaLeftPixels="0" GPano:CroppedAreaTopPixels="0"/></rdf:RDF></x:xmpmeta>`;
  const body = new TextEncoder().encode(xmp);
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('Ikke et JPEG-bilde');
  // Keep the JFIF header first, as readers expect.
  const at = jpeg[2] === 0xff && jpeg[3] === 0xe0 ? 4 + jpeg[4] * 256 + jpeg[5] : 2;
  const out = new Uint8Array(jpeg.length + body.length + 4);
  out.set(jpeg.subarray(0, at));
  out.set([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255], at);
  out.set(body, at + 4);
  out.set(jpeg.subarray(at), at + 4 + body.length);
  return out;
}
