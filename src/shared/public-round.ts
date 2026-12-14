const extensions: Record<string,string> = {"image/png":"png","image/jpeg":"jpg","image/webp":"webp"};

export function publicRatingKey(round: string, sha: string, contentType: string) {
  const ext = extensions[contentType];
  return ext ? `public-contribution/rating/${round}/${sha}.${ext}` : null;
}
