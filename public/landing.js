// A link to a place in the app given from the root (https://review.heocr.org/#hw/s/<round>, say) opens that place in
// the app at /app/, which keeps it through the Google sign-in.
// eslint-disable-next-line no-undef -- a browser script
if (location.hash.length > 1) location.replace("/app/" + location.hash);
