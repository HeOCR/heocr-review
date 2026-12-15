const extensions: Record<string,string> = {"image/png":"png","image/jpeg":"jpg","image/webp":"webp"};

export function publicRatingKey(round: string, sha: string, contentType: string) {
  const ext = extensions[contentType];
  return ext ? `public-contribution/rating/${round}/${sha}.${ext}` : null;
}

/** Rights are independent of the split. An exact, reviewed manifest must cover the visible credit too. */
export function publicOrigin(origin:unknown, split:string, credit:unknown) {
  if (split!=="train" && split!=="dev") return false;
  if (credit!==undefined && (typeof credit!=="string" || !credit.trim() || credit.length>600 ||
      /[\u0000-\u001f\u202a-\u202e]/u.test(credit))) return false;
  if (origin==="cc_by") return typeof credit==="string" &&
    /https:\/\/creativecommons\.org\/licenses\/by\/[1-4]\.0\//.test(credit) &&
    credit.replace(/https:\/\/\S+/g,"").trim().length>=8;
  return origin==="synthetic" || origin===split+"_pd" || origin===split+"_cc0";
}
