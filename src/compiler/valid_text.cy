// Text passed here is already a Cyna string, a parser span, or generated ASCII.
// A failed conversion means one of those boundaries broke its UTF-8 contract.
pub fn from_bytes(bytes: []const u8): string {
    return string.from(bytes) catch (code) {
        panic("Weiv produced invalid UTF-8 text");
    };
}
