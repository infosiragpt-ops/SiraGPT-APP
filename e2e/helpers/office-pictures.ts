import sharp from "sharp"

export async function photo(updated = false) {
  const source = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240">' +
    '<rect width="400" height="240" fill="' + (updated ? "#DBEEFF" : "#FBE6D8") + '"/>' +
    '<circle cx="314" cy="68" r="34" fill="' + (updated ? "#F8C461" : "#E78761") + '"/>' +
    '<path d="M 0 240 V 184 L 114 62 L 264 240" fill="' + (updated ? "#336CB2" : "#86505D") + '"/>' +
    '<path d="M 60 240 L 250 94 L 400 216 V 240" fill="' + (updated ? "#183E71" : "#4E3144") + '"/></svg>')
  return updated
    ? { name: "Mañana.jpg", mimeType: "image/jpeg", buffer: await sharp(source).jpeg().toBuffer() }
    : { name: "Tarde.png", mimeType: "image/png", buffer: await sharp(source).png().toBuffer() }
}
