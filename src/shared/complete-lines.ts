/** Original upright image pixels. Clockwise from top left, with +y down. */
export type Point = [number,number];
export type Quad = [Point,Point,Point,Point];
export interface PageLine { source:number|null; box:Quad; text:string }
export interface Revision { corners:Quad; lines:PageLine[] }
export interface LineHints {
  expected:number; checkCount:boolean; sources:("extracted"|"proposal"|"projection")[];
  /** Owner-only context. These previously accepted boxes never enter the revision. */
  done?:Quad[];
  reasons?:("cer"|"ref_order_unresolved"|"off_capture"|"edge_clip"|null)[];
  /** Complete-page packages: expected texts with no box yet (type what is written), and the package ids per line. */
  missing?:string[];
  refs?:string[];
  item?:string;
  /** The package's page size when the stored page was scaled down; exports scale answers back to it. */
  sourcePx?:[number,number];
  /** EXIF orientation of the package's raw pixels (3, 6 or 8) when the stored page was turned upright. */
  orientation?:number;
  outside?:number;
  recapture?:boolean;
}
export interface LinePage extends Revision { id:string; width:number; height:number; hints?:LineHints }
export const frame = (w:number,h:number):Quad => [[0,0],[w,0],[w,h],[0,h]];
/** Unmirrored EXIF orientations (1, 3, 6, 8): a point in the raw w×h pixels to the upright image, and back. */
export const uprightPoint = (o:number,w:number,h:number):(p:Point)=>Point =>
  o===3?([x,y])=>[w-x,h-y]:o===6?([x,y])=>[h-y,x]:o===8?([x,y])=>[y,w-x]:p=>p;
export const rawPoint = (o:number,w:number,h:number):(p:Point)=>Point =>
  o===3?([x,y])=>[w-x,h-y]:o===6?([x,y])=>[y,h-x]:o===8?([x,y])=>[w-y,x]:p=>p;
export const lineObject = (pin:string) => "complete-lines/v1/"+pin;
export const isPin = (s:unknown):s is string => typeof s==="string" && /^[a-f0-9]{64}$/.test(s);

export function validQuad(q:unknown,w:number,h:number):q is Quad {
  if (!Array.isArray(q) || q.length!==4 || !q.every(p=>Array.isArray(p) && p.length===2 &&
    p.every(Number.isFinite) && p[0]>=0 && p[0]<=w && p[1]>=0 && p[1]<=h)) return false;
  return q.every(([x,y],i)=>{
    const [u,v]=q[(i+1)%4], [a,b]=q[(i+2)%4];
    return (u-x)*(b-y)-(v-y)*(a-x)>=1;
  });
}

/** Reject malformed geometry, hidden fields, duplicate source associations and blank human additions. */
export function revision(data:unknown,w:number,h:number,originals?:number):data is Revision {
  if (!data || typeof data!=="object" || Object.keys(data).sort().join()!=="corners,lines") return false;
  const {corners,lines}=data as Revision;
  const seen=new Set<number>();
  return validQuad(corners,w,h) && Array.isArray(lines) && lines.length<=500 &&
    (originals===undefined || lines.length>0) && lines.every((line,i)=>{
      if (!line || Object.keys(line).sort().join()!=="box,source,text" || !validQuad(line.box,w,h) ||
          typeof line.text!=="string" || line.text.length>2000 || /[\r\n\u2028\u2029]/u.test(line.text)) return false;
      if (originals===undefined) return line.source===i;
      if (!line.text.trim()) return false;
      if (line.source===null) return true;
      if (!Number.isInteger(line.source) || line.source<0 || line.source>=originals || seen.has(line.source)) return false;
      seen.add(line.source);
      return true;
    });
}

type Matrix = [number,number,number,number,number,number,number,number,number];

/** Unit page to upright capture, in row-major order. Corners are validated before use. */
function samplingMatrix([[x,y],[a,b],[c,d],[e,f]]:Quad):Matrix {
  const dx=a-c,dy=b-d,ex=e-c,ey=f-d,rx=x-a+c-e,ry=y-b+d-f,det=dx*ey-dy*ex;
  const g=(rx*ey-ry*ex)/det,h=(dx*ry-dy*rx)/det;
  return [a-x+g*a,e-x+h*e,x,b-y+g*b,f-y+h*f,y,g,h,1];
}

export function perspective(q:Quad) {
  const [a,b,c,d,e,f,g,h]=samplingMatrix(q);
  return (u:number,v:number):Point=>{
    const z=1+g*u+h*v;
    return [(a*u+b*v+c)/z,(d*u+e*v+f)/z];
  };
}

export interface Rectification { width:number; height:number; sourceToPage:Matrix }

/** Invert the sampler and scale to full page pixels, independent of preview resolution. */
export function rectification(q:Quad):Rectification {
  const edge=(i:number,j:number)=>Math.hypot(q[i]![0]-q[j]![0],q[i]![1]-q[j]![1]);
  const width=Math.max(1,Math.round(Math.max(edge(0,1),edge(3,2))));
  const height=Math.max(1,Math.round(Math.max(edge(0,3),edge(1,2))));
  const [a,b,c,d,e,f,g,h]=samplingMatrix(q);
  const det=a*(e-f*h)-b*(d-f*g)+c*(d*h-e*g);
  const x=width/det,y=height/det;
  return {width,height,sourceToPage:[
    x*(e-f*h),x*(c*h-b),x*(b*f-c*e),
    y*(f*g-d),y*(a-c*g),y*(c*d-a*f),
    (d*h-e*g)/det,(b*g-a*h)/det,(a*e-b*d)/det,
  ]};
}

/** Preserve out-of-frame coordinates. A box crossing the projective horizon has no finite polygon. */
export function projectBox({sourceToPage:[a,b,c,d,e,f,g,h,i]}:Rectification,box:Quad):Quad|null {
  const projected:Point[]=[];
  for(const [x,y] of box) {
    const z=g*x+h*y+i;
    if(!(z>1e-10))return null;
    projected.push([(a*x+b*y+c)/z,(d*x+e*y+f)/z]);
  }
  return projected as Quad;
}

export function projectedRevision(data:Revision) {
  const transform=rectification(data.corners);
  return {...transform,boxes:data.lines.map(line=>projectBox(transform,line.box))};
}
