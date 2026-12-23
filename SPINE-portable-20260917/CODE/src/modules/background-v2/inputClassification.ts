import {validateColor,validateRaster} from '../cutout-processing/core.ts';
import type {Raster,RGB} from '../cutout-processing/types.ts';

export const INPUT_CLASSIFICATION_VERSION = 'border-patch-classification-v2';
export type Edge = 'top' | 'right' | 'bottom' | 'left';
export interface BackgroundPatch {
  x:number; y:number; size:number; edges:Edge[]; opaquePixels:number; totalPixels:number;
  medianRgb:RGB | null; medianAbsoluteDeviation:RGB | null; valid:boolean;
}
export interface InputClassification {
  version:typeof INPUT_CLASSIFICATION_VERSION;
  route:'transparent' | 'trusted-background' | 'unknown-background';
  boundary:{pixelCount:number; transparentPixels:number; thresholdAlpha:4; transparentRatio:number};
  background:{kind:'picked' | 'estimated' | 'unknown'; rgb:RGB | null; confidence:'explicit' | 'trusted' | 'uncertain'};
  patches:BackgroundPatch[];
  patchGeometry:{size:number; uniquePositions:number; independentPositions:number};
  winningPatchIndices:number[];
  preserveSourceAlpha:boolean;
  allowInitialSegmentation:boolean;
  colorDependencyReady:boolean;
  /** A color estimate or eyedropper alone never proves a per-pixel compositing matte. */
  allowExactRgbRecovery:false;
  reason:'transparent-boundary' | 'explicit-background' | 'consistent-border-patches' | 'insufficient-independent-patches' | 'inconsistent-border-patches';
}
type Geometry={x:number;y:number;size:number;edges:Edge[]};
const median=(values:number[])=>{
  values.sort((a,b)=>a-b);const i=Math.floor(values.length/2);
  return values.length%2?values[i]!:(values[i-1]!+values[i]!)/2;
};
const overlap=(a:Geometry,b:Geometry)=>a.x<b.x+b.size&&b.x<a.x+a.size&&a.y<b.y+b.size&&b.y<a.y+a.size;
function patchGeometry(width:number,height:number){
  const minimum=Math.min(width,height),size=Math.min(minimum,Math.max(4,Math.min(24,Math.floor(minimum*.02))));
  const right=width-size,bottom=height-size,mx=Math.floor(right/2),my=Math.floor(bottom/2);
  const positions:[[number,number],[number,number],[number,number],[number,number],[number,number],[number,number],[number,number],[number,number]]=[[0,0],[right,0],[right,bottom],[0,bottom],[mx,0],[right,my],[mx,bottom],[0,my]];
  const unique=new Map<string,Geometry>();
  for(const [x,y] of positions){const edges:Edge[]=[];if(y===0)edges.push('top');if(x+size===width)edges.push('right');if(y+size===height)edges.push('bottom');if(x===0)edges.push('left');unique.set(`${x}/${y}`,{x,y,size,edges});}
  const all=[...unique.values()];let selected:Geometry[]=[];
  // At most eight patches: exact enumeration avoids counting overlapping tiny-image votes.
  // Ties keep the first geometry set in fixed corner-then-midpoint order, independent of colors.
  for(let bits=1;bits<(1<<all.length);bits++){
    const candidate=all.filter((_,i)=>(bits&(1<<i))!==0);
    if(candidate.length<=selected.length)continue;
    if(candidate.every((a,i)=>candidate.slice(i+1).every(b=>!overlap(a,b))))selected=candidate;
  }
  return {size,uniquePositions:all.length,selected};
}
function analyzePatch(raster:Raster,g:Geometry):BackgroundPatch{
  const channels:[number[],number[],number[]]=[[],[],[]];let opaquePixels=0;
  for(let y=g.y;y<g.y+g.size;y++)for(let x=g.x;x<g.x+g.size;x++){
    const offset=(y*raster.width+x)*4;
    if(raster.rgba[offset+3]!<250)continue;
    opaquePixels++;for(let c=0;c<3;c++)channels[c]!.push(raster.rgba[offset+c]!);
  }
  const totalPixels=g.size*g.size;
  if(!opaquePixels)return {...g,opaquePixels,totalPixels,medianRgb:null,medianAbsoluteDeviation:null,valid:false};
  const medianRgb=channels.map(median) as unknown as RGB;
  const medianAbsoluteDeviation=channels.map((values,c)=>median(values.map(v=>Math.abs(v-medianRgb[c]!)))) as unknown as RGB;
  return {...g,opaquePixels,totalPixels,medianRgb,medianAbsoluteDeviation,valid:opaquePixels*5>=totalPixels*4&&medianAbsoluteDeviation.every(v=>v<=8)};
}
function chooseBackground(patches:BackgroundPatch[]):number[]{
  const valid=patches.map((p,i)=>({p,i})).filter(({p})=>p.valid);let winner:number[]=[];
  for(let bits=1;bits<(1<<valid.length);bits++){
    const cluster=valid.filter((_,i)=>(bits&(1<<i))!==0);
    if(cluster.length<4||cluster.length*4<valid.length*3||cluster.length<=winner.length)continue;
    if(new Set(cluster.flatMap(({p})=>p.edges)).size<3)continue;
    // Complete-link distance prevents a chain of near colors from spanning an untrusted gradient.
    if(!cluster.every(({p},i)=>cluster.slice(i+1).every(({p:q})=>p.medianRgb!.every((v,c)=>Math.abs(v-q.medianRgb![c]!)<=16))))continue;
    winner=cluster.map(c=>c.i);
  }
  return winner;
}
export function classifyInput(raster:Raster,options:{pickedRgb?:RGB | null}={}):InputClassification{
  validateRaster(raster,'background source');if(options.pickedRgb!=null)validateColor(options.pickedRgb,'picked background');
  let pixelCount=0,transparentPixels=0;
  const count=(x:number,y:number)=>{pixelCount++;if(raster.rgba[(y*raster.width+x)*4+3]!<=4)transparentPixels++;};
  for(let x=0;x<raster.width;x++)count(x,0);
  if(raster.height>1)for(let x=0;x<raster.width;x++)count(x,raster.height-1);
  for(let y=1;y<raster.height-1;y++){count(0,y);if(raster.width>1)count(raster.width-1,y);}
  const transparent=transparentPixels*100>=pixelCount*85;
  const geometry=patchGeometry(raster.width,raster.height),patches=geometry.selected.map(g=>analyzePatch(raster,g));
  const winningPatchIndices=transparent?[]:chooseBackground(patches);
  let background:InputClassification['background']={kind:'unknown',rgb:null,confidence:'uncertain'};
  if(options.pickedRgb!=null)background={kind:'picked',rgb:[...options.pickedRgb] as unknown as RGB,confidence:'explicit'};
  else if(winningPatchIndices.length){
    const rgb=[0,1,2].map(c=>Math.round(median(winningPatchIndices.map(i=>patches[i]!.medianRgb![c]!)))) as unknown as RGB;
    background={kind:'estimated',rgb,confidence:'trusted'};
  }
  const route=transparent?'transparent':background.rgb?'trusted-background':'unknown-background';
  return {version:INPUT_CLASSIFICATION_VERSION,route,boundary:{pixelCount,transparentPixels,thresholdAlpha:4,transparentRatio:transparentPixels/pixelCount},background,patches,
    patchGeometry:{size:geometry.size,uniquePositions:geometry.uniquePositions,independentPositions:geometry.selected.length},winningPatchIndices,
    preserveSourceAlpha:transparent,allowInitialSegmentation:!transparent&&background.rgb!==null,colorDependencyReady:background.rgb!==null,allowExactRgbRecovery:false,
    reason:transparent?'transparent-boundary':background.kind==='picked'?'explicit-background':background.kind==='estimated'?'consistent-border-patches':geometry.selected.length<4?'insufficient-independent-patches':'inconsistent-border-patches'};
}
