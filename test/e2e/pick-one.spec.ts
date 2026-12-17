import { test, expect } from "@playwright/test";
import sharp from "sharp";
import type { PickItem } from "../../src/shared/pick-one";

for (const lang of ["he","en"]) test("owner picks readings in "+lang,async({page})=>{
  const mobile=lang==="he";
  await page.setViewportSize({width:mobile?360:1150,height:860});
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="70">'+
    '<rect width="1100" height="70" fill="#fff"/><path d="M40 35h700 M800 20v30 M1020 20v30" stroke="#222" stroke-width="9"/></svg>')).png().toBuffer();
  const base={a:"אבג דהו",gemini:"אבד דהו",diff:[["replace",2,3,2,3]],type:"letters",category:"letter_pair",
    letterPairs:["ג/ד ג>ד"],slice:0,total:3,open:40} as const;
  const items:PickItem[]=[
    {...base,id:"demo-00001",batchLeft:3,done:0},{...base,id:"demo-00002",batchLeft:2,done:1},{...base,id:"demo-00003",batchLeft:1,done:2}];
  const answers=new Map<string,{choice:string;note:string}>();
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/batches",r=>r.fulfill({json:{batches:[]}}));
  await page.route("**/api/hw-rating",r=>r.fulfill({json:{sessions:[]}}));
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000002",isAdmin:true,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],pickRounds:[{round:"demo-round",n:3}]}}));
  await page.route("**/api/pick-one/demo-round/**",r=>{
    const path=new URL(r.request().url()).pathname.split("/").slice(4);
    if (path[0]==="next") {
      const next=items.find(i=>!answers.has(i.id));
      return r.fulfill({json:{item:next??null}});
    }
    const item=items.find(i=>i.id===path[0])!;
    if (path[1]==="crop") return r.fulfill({body:png,contentType:"image/png"});
    if (path[1]==="answer") { answers.set(item.id,r.request().postDataJSON()); return r.fulfill({json:{ok:true}}); }
    return r.fulfill({json:{item:{...item,...(answers.has(item.id)?{answer:answers.get(item.id)}:{})}}});
  });
  await page.goto("/app/?lang="+lang+"#tasks");
  await page.locator('a[href="#task/pick/demo-round"]').click();
  await expect(page.locator(".po-reading mark")).toHaveText(["ג","ד"]);
  await expect(page.locator(".po-progress")).toContainText(mobile?"3 שורות בחבילה שלכם":"3 lines in your batch");
  await expect(page.locator(".po-progress")).toContainText(mobile?"0 / 3 הוכרעו":"0 / 3 decided");
  await expect(page.locator(".po-crop")).toBeVisible();
  await page.screenshot({path:`test-results/pick-one-${lang}.png`});
  await page.locator(".po-note").fill("note");
  await page.getByRole("button",{name:"2 · Gemini"}).click();
  await expect(page.locator(".po-meta")).toContainText("demo-00002");
  await page.keyboard.press("1");
  await expect(page.locator(".po-meta")).toContainText("demo-00003");
  await page.getByRole("button",{name:mobile?"חזרה":"Back"}).click();
  await expect(page.locator(".po-meta")).toContainText("demo-00002");
  await expect(page.locator(".po-saved")).toHaveText("1 · A");
  await page.getByRole("button",{name:mobile?"3 · אף אחת":"3 · Neither"}).click();
  await expect(page.locator(".po-meta")).toContainText("demo-00003");
  await page.keyboard.press("3");
  await expect(page.getByText(mobile?"אין כרגע שורות פתוחות. תודה!":"No open lines right now. Thank you!")).toBeVisible();
  expect(Object.fromEntries(answers)).toEqual({"demo-00001":{choice:"Gemini",note:"note"},
    "demo-00002":{choice:"neither",note:""},"demo-00003":{choice:"neither",note:""}});
});

test("the note field is readable in every theme",async({page})=>{
  const item={id:"demo-00001",a:"אבג",gemini:"אבד",diff:[["replace",2,3,2,3]],type:"letters",category:"letter_pair",letterPairs:[],
    slice:0,batchLeft:1,open:0};
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000002",isAdmin:true,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/pick-one/demo-round/next",r=>r.fulfill({json:{item}}));
  await page.route("**/api/pick-one/demo-round/*/crop",r=>r.fulfill({status:404}));
  const colours=()=>page.locator(".po-note").evaluate(el=>{const s=getComputedStyle(el);return [s.backgroundColor,s.color];});
  // A light page on a dark system: the case that drew a dark grey field under dark text.
  await page.emulateMedia({colorScheme:"dark"});
  await page.goto("/app/?lang=en#task/pick/demo-round");
  await expect(page.locator(".po-note")).toBeVisible();
  await page.evaluate(()=>document.documentElement.setAttribute("data-theme","light"));
  expect(await colours()).toEqual(["rgb(255, 255, 255)","rgb(12, 18, 34)"]);
  await page.evaluate(()=>document.documentElement.removeAttribute("data-theme"));
  expect(await colours()).toEqual(["rgb(20, 20, 20)","rgb(236, 235, 232)"]);
  await page.emulateMedia({colorScheme:"light"});
  expect(await colours()).toEqual(["rgb(255, 255, 255)","rgb(12, 18, 34)"]);
});

for (const lang of ["he","en"]) test("a volunteer picks readings in "+lang,async({page})=>{
  const mobile=lang==="he";
  await page.setViewportSize({width:mobile?360:1150,height:860});
  const scan="https://archive.org/download/demo00book/demo00book.pdf";
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="60"><rect width="900" height="60" fill="#fff"/>'+
    '<path d="M40 30h700" stroke="#222" stroke-width="9"/></svg>')).png().toBuffer();
  const item=(n:number,left:number)=>({id:"pby-0000"+n,a:"בית־ספר",gemini:"בית-ספר",diff:[["replace",3,4,3,4]],type:"letters",category:"dash",
    letterPairs:[],slice:0,batchLeft:left,open:100,dashRule:true,sourceUrl:scan,
    credit:{he:"פרויקט בן־יהודה",en:"Project Ben-Yehuda"}});
  const queue=[item(1,3),item(2,2),item(3,1)],answers:Array<[string,unknown]>=[];
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000009",isAdmin:false,hwOnly:true,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],pickLines:3}}));
  await page.route("**/api/pick-one/public/**",r=>{
    const path=new URL(r.request().url()).pathname.split("/").slice(4);
    if (path[0]==="next") return r.fulfill({json:{item:queue[0]??null}});
    if (path[1]==="crop") return r.fulfill({body:png,contentType:"image/png"});
    answers.push([path[0]!,r.request().postDataJSON()]);
    queue.shift();
    // The second line's lease ran out and someone else took it: the page moves on.
    return path[0]==="pby-00002" ? r.fulfill({status:409,json:{error:"already_settled"}}) : r.fulfill({json:{ok:true}});
  });
  await page.goto("/app/?lang="+lang+"#tasks");
  await page.locator('a[href="#task/pick/public"]').click();
  await expect(page.locator(".po-rule")).toContainText(mobile?"מקף":"dash or maqaf");
  const link=page.locator(".po-credit a");
  await expect(link).toHaveAttribute("href",scan);
  await expect(page.locator(".po-credit")).toContainText(mobile?"פרויקט בן־יהודה":"Project Ben-Yehuda");
  await expect(page.locator(".po-progress")).toContainText(mobile?"3 שורות בחבילה שלכם":"3 lines in your batch");
  await expect(page.locator(".po-back")).toHaveCount(0);
  await page.screenshot({path:`test-results/pick-one-public-${lang}.png`});
  await page.getByRole("button",{name:"2 · Gemini"}).click();
  await expect(page.locator(".po-meta")).toContainText("pby-00002");
  await page.keyboard.press("1");
  await expect(page.locator(".po-meta")).toContainText("pby-00003");
  await page.locator(".po-note").fill("smudge");
  await page.keyboard.press("Tab");
  await page.keyboard.press("3");
  await expect(page.getByText(mobile?"אין כרגע שורות פתוחות. תודה!":"No open lines right now. Thank you!")).toBeVisible();
  expect(answers).toEqual([["pby-00001",{choice:"Gemini",note:""}],["pby-00002",{choice:"A",note:""}],
    ["pby-00003",{choice:"neither",note:"smudge"}]]);
});

for (const lang of ["he","en"]) test("a volunteer confirms highlighted marks in "+lang,async({page})=>{
  const mobile=lang==="he";
  await page.setViewportSize({width:mobile?360:1150,height:860});
  const scan="https://archive.org/download/demo00book/demo00book.pdf";
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="60"><rect width="900" height="60" fill="#fff"/>'+
    '<path d="M40 30h700" stroke="#222" stroke-width="9"/></svg>')).png().toBuffer();
  const text="„שלום” – אמר";
  const item=(n:number,left:number)=>({id:"pby-c-0000"+n,a:text,gemini:text,diff:[["replace",0,1,0,1],["replace",5,6,5,6],["replace",7,8,7,8]],
    type:"marks",category:"marks_or_quotes",letterPairs:[],slice:0,batchLeft:left,open:100,kind:"confirm",sourceUrl:scan,
    credit:{he:"פרויקט בן־יהודה",en:"Project Ben-Yehuda"}});
  const queue=[item(1,3),item(2,2),item(3,1)],answers:Array<[string,unknown]>=[];
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000009",isAdmin:false,hwOnly:true,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],pickLines:3}}));
  await page.route("**/api/pick-one/public/**",r=>{
    const path=new URL(r.request().url()).pathname.split("/").slice(4);
    if (path[0]==="next") return r.fulfill({json:{item:queue[0]??null}});
    if (path[1]==="crop") return r.fulfill({body:png,contentType:"image/png"});
    answers.push([path[0]!,r.request().postDataJSON()]);
    queue.shift();
    return r.fulfill({json:{ok:true}});
  });
  await page.goto("/app/?lang="+lang+"#tasks");
  await page.locator('a[href="#task/pick/public"]').click();
  await expect(page.locator(".po-reading")).toHaveCount(1);
  await expect(page.locator(".po-reading mark")).toHaveText(["„","”","–"]);
  await expect(page.locator(".po-rule")).toHaveCount(0);
  await expect(page.locator(".po-fix-panel")).toBeHidden();
  await page.screenshot({path:`test-results/confirm-mark-${lang}.png`});
  await page.keyboard.press("1");
  await expect(page.locator(".po-meta")).toContainText("pby-c-00002");
  await page.getByRole("button",{name:mobile?"2 · שגוי":"2 · Wrong"}).click();
  await expect(page.locator(".po-fix-panel")).toBeVisible();
  await expect(page.locator(".po-fix")).toHaveValue(text);
  // Third mark: the en dash becomes an em dash; the line is rebuilt around it.
  await page.locator(".po-marks").nth(2).getByRole("button",{name:"—",exact:true}).click();
  await expect(page.locator(".po-fix")).toHaveValue("„שלום” — אמר");
  await page.screenshot({path:`test-results/confirm-mark-fix-${lang}.png`});
  await page.getByRole("button",{name:mobile?"שמירה: שגוי":"Save: wrong"}).click();
  await expect(page.locator(".po-meta")).toContainText("pby-c-00003");
  await page.keyboard.press("3");
  await expect(page.getByText(mobile?"אין כרגע שורות פתוחות. תודה!":"No open lines right now. Thank you!")).toBeVisible();
  expect(answers).toEqual([["pby-c-00001",{choice:"correct",note:""}],["pby-c-00002",{choice:"wrong",note:"",fix:"„שלום” — אמר"}],
    ["pby-c-00003",{choice:"unsure",note:""}]]);
});

for (const lang of ["he","en"]) test("a volunteer types lines in "+lang,async({page})=>{
  const mobile=lang==="he";
  await page.setViewportSize({width:mobile?360:1150,height:860});
  const scan="https://archive.org/download/demo00book/demo00book.pdf";
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="70"><rect width="2400" height="70" fill="#fff"/>'+
    '<path d="M40 35h2300" stroke="#222" stroke-width="9"/></svg>')).png().toBuffer();
  const long="ויהי בימים ההם ויגדל משה ויצא אל אחיו וירא בסבלתם וירא איש מצרי מכה איש עברי מאחיו ויפן כה וכה וירא כי אין איש";
  const item=(n:number,left:number,a:string)=>({id:"pby-t-0000"+n,a,gemini:a,diff:n===1?[["replace",0,4,0,4]]:[],type:"cer",
    category:"cer_over_25",letterPairs:[],slice:0,batchLeft:left,open:100,kind:"type",sourceUrl:scan,
    credit:{he:"פרויקט בן־יהודה",en:"Project Ben-Yehuda"}});
  const queue=[item(1,3,long),item(2,2,"בראשית"),item(3,1,"שורה")],answers:Array<[string,unknown]>=[];
  await page.route("**/api/config",async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),openContribution:true}});
  });
  await page.route("**/api/me",r=>r.fulfill({json:{reviewerId:"rv_00000009",isAdmin:false,hwOnly:true,termsCurrent:true,openConsentCurrent:true}}));
  await page.route("**/api/public-tasks",r=>r.fulfill({json:{tasks:[],pickLines:1001,confirmLines:40,typeLines:3}}));
  let asked="";
  await page.route("**/api/pick-one/public/**",r=>{
    const url=new URL(r.request().url()),path=url.pathname.split("/").slice(4);
    if (path[0]==="next") { asked=url.search; return r.fulfill({json:{item:queue[0]??null}}); }
    if (path[1]==="crop") return r.fulfill({body:png,contentType:"image/png"});
    answers.push([path[0]!,r.request().postDataJSON()]);
    queue.shift();
    return r.fulfill({json:{ok:true}});
  });
  await page.goto("/app/?lang="+lang+"#tasks");
  await expect(page.locator('a[href="#task/marks/public"]')).toBeVisible();
  await page.locator('a[href="#task/type/public"]').click();
  await expect(page.locator(".po-type")).toHaveValue(long);
  expect(asked).toBe("?kind=type");
  await expect(page.locator("h1")).toHaveText(mobile?"הקלדת השורה":"Type the line");
  await expect(page.locator(".po-reading mark")).toHaveText([long.slice(0,4)]);
  // A long line wraps inside the field on a phone: nothing scrolls sideways but the crop.
  const box=await page.locator(".po-type").boundingBox();
  expect(box!.width).toBeLessThanOrEqual(mobile?360:1150);
  expect(await page.locator(".po-type").evaluate(el=>el.scrollHeight<=el.clientHeight+4)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/type-line-${lang}.png`,fullPage:true});
  // Fix the end of the line, add a dagesh and a qamats from the palette at the caret, Enter alone does not send.
  const field=page.locator(".po-type");
  await field.fill("ויהי בימים");
  await field.press("End");
  await page.locator(".po-palette summary").click();
  await page.getByRole("button",{name:(mobile?"הוספת ":"Insert ")+"U+05BC"}).click();
  await page.getByRole("button",{name:(mobile?"הוספת ":"Insert ")+"U+05B8"}).click();
  await expect(field).toHaveValue("ויהי בימיםָּ");
  await expect(field).toBeFocused();
  await field.press("Enter");
  expect(answers).toHaveLength(0);
  await page.screenshot({path:`test-results/type-line-niqqud-${lang}.png`});
  await field.press("Control+Enter");
  await expect(page.locator(".po-meta")).toContainText("pby-t-00002");
  await page.getByRole("button",{name:mobile?"לא קריא":"Can't read"}).click();
  await expect(page.locator(".po-meta")).toContainText("pby-t-00003");
  await page.getByRole("button",{name:mobile?"לא שורה אחת":"Not one line"}).click();
  await expect(page.getByText(mobile?"אין כרגע שורות פתוחות. תודה!":"No open lines right now. Thank you!")).toBeVisible();
  expect(answers).toEqual([["pby-t-00001",{choice:"submit",note:"",fix:"ויהי בימיםָּ".normalize("NFC")}],
    ["pby-t-00002",{choice:"unreadable",note:""}],["pby-t-00003",{choice:"not_one_line",note:""}]]);
});
