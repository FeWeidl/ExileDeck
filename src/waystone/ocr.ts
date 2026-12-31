/** Local OCR of the captured frame, returning text lines with their positions (normalized 0..1). */
import {ocrPrep} from "../runes/image";

const workerCode = `
self.onmessage=async ({data:{img,eng}})=>{
  try{
    const t=await TesseractCore();
    t.FS.writeFile('eng.traineddata',new Uint8Array(eng));
    const api=new t.TessBaseAPI();
    if(api.Init('.', 'eng',1)!==0)throw Error('English model failed');
    api.SetPageSegMode(3);
    api.SetVariable('user_defined_dpi','300');
    const p=t._malloc(img.data.length);
    t.HEAPU8.set(img.data,p);
    api.SetImage(p,img.width,img.height,4,img.width*4);
    api.Recognize(null);
    const tsv=api.GetTSVText(0)||'';
    api.Clear();
    t._free(p);
    self.postMessage({tsv});
  }catch(e){self.postMessage({error:String(e)})}
}`;

export type AssetLoaderLike=(name:"core.js"|"eng.bin")=>Promise<Uint8Array>;
export type OcrLine={text:string,box:[number,number,number,number]};

export function parseTsv(tsv:string,width:number,height:number):OcrLine[]{
  const groups=new Map<string,{words:string[],x0:number,y0:number,x1:number,y1:number}>();
  for(const row of tsv.split("\n")){
    const c=row.split("\t");
    if(c.length<12 || c[0]!=="5")continue;
    const conf=Number(c[10]);
    const text=c.slice(11).join("\t").trim();
    if(!text || !(conf>=30))continue;
    const left=Number(c[6]),top=Number(c[7]),w=Number(c[8]),h=Number(c[9]);
    const key=`${c[2]}/${c[3]}/${c[4]}`;
    const g=groups.get(key);
    if(!g)groups.set(key,{words:[text],x0:left,y0:top,x1:left+w,y1:top+h});
    else{g.words.push(text);g.x0=Math.min(g.x0,left);g.y0=Math.min(g.y0,top);g.x1=Math.max(g.x1,left+w);g.y1=Math.max(g.y1,top+h)}
  }
  return [...groups.values()].map(g=>({text:g.words.join(" "),box:[g.x0/width,g.y0/height,g.x1/width,g.y1/height] as [number,number,number,number]}));
}

export async function ocrLines(pixels:ImageData,loadAsset:AssetLoaderLike):Promise<OcrLine[]>{
  // Tooltips are light text on a dark background: invert to dark on light for Tesseract.
  const prep=ocrPrep({width:pixels.width,height:pixels.height,data:pixels.data},{channel:"max",lo:90,hi:210,adaptive:false});
  const [coreBytes,engBytes]=await Promise.all([loadAsset("core.js"),loadAsset("eng.bin")]);
  if(!coreBytes.length||!engBytes.length)throw Error("Local OCR assets missing.");
  const engCopy=engBytes.slice();
  const url=URL.createObjectURL(new Blob([new TextDecoder().decode(coreBytes),"\n",workerCode],{type:"text/javascript"}));
  const worker=new Worker(url);
  try{
    const tsv=await new Promise<string>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error("OCR timed out")),25000);
      worker.onerror=()=>{clearTimeout(timeout);reject(Error("OCR worker failed"))};
      worker.onmessage=({data})=>{clearTimeout(timeout);data.error?reject(Error(data.error)):resolve(data.tsv)};
      const buf=new Uint8Array(prep.data.length);
      buf.set(prep.data as ArrayLike<number>);
      worker.postMessage({img:{data:buf,width:prep.width,height:prep.height},eng:engCopy.buffer},[engCopy.buffer]);
    });
    return parseTsv(tsv,pixels.width,pixels.height);
  }finally{worker.terminate();URL.revokeObjectURL(url)}
}
