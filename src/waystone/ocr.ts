/** Fast local OCR of the Waystone tooltip region: cursor-cropped, warm Worker, bounded timeout. */
import {crop, ocrPrep, resize} from "../runes/image";

const workerCode = `
let ready=null;
async function getApi(eng){
  if(!ready){
    ready=(async()=>{
      const t=await TesseractCore();
      t.FS.writeFile('eng.traineddata',new Uint8Array(eng));
      const api=new t.TessBaseAPI();
      if(api.Init('.','eng',1)!==0)throw Error('English model failed');
      api.SetPageSegMode(3);
      api.SetVariable('user_defined_dpi','300');
      return {t,api};
    })();
  }
  return ready;
}
self.onmessage=async ({data:{id,img,eng}})=>{
  try{
    const {t,api}=await getApi(eng);
    const p=t._malloc(img.data.length);
    t.HEAPU8.set(img.data,p);
    api.SetImage(p,img.width,img.height,4,img.width*4);
    api.Recognize(null);
    const tsv=api.GetTSVText(0)||'';
    api.Clear();
    t._free(p);
    self.postMessage({id,tsv});
  }catch(e){self.postMessage({id,error:String(e)})}
}`;

export type AssetLoaderLike=(name:"core.js"|"eng.bin")=>Promise<Uint8Array>;
export type OcrLine={text:string,box:[number,number,number,number]};

const IDLE_MS=60000;
let warmWorker:Worker|null=null;
let warmUrl:string|null=null;
let idleTimer:ReturnType<typeof setTimeout>|undefined;
let reqId=0;

function releaseWorker(){
  if(idleTimer){clearTimeout(idleTimer);idleTimer=undefined}
  if(warmWorker){warmWorker.terminate();warmWorker=null}
  if(warmUrl){URL.revokeObjectURL(warmUrl);warmUrl=null}
}

function touchIdle(){
  if(idleTimer)clearTimeout(idleTimer);
  idleTimer=setTimeout(releaseWorker,IDLE_MS);
}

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

export async function ocrLines(
  pixels:ImageData,
  loadAsset:AssetLoaderLike,
  cursor?:[number,number],
  timeoutMs=6000
):Promise<OcrLine[]>{
  const W=pixels.width,H=pixels.height;
  const cx=Math.round((cursor?cursor[0]:0.5)*W);
  const cy=Math.round((cursor?cursor[1]:0.5)*H);
  const cw=Math.min(W,Math.max(320,Math.round(W*0.52)));
  const ch=Math.min(H,Math.max(240,Math.round(H*0.72)));
  const x0=Math.max(0,Math.min(W-cw,cx-Math.round(cw/2)));
  const y0=Math.max(0,Math.min(H-ch,cy-Math.round(ch/2)));

  let region=crop({width:W,height:H,data:pixels.data},x0,y0,cw,ch);
  if(region.width>640){
    const scale=640/region.width;
    region=resize(region,640,Math.max(1,Math.round(region.height*scale)));
  }
  const prep=ocrPrep(region,{channel:"max",lo:90,hi:210,adaptive:false});

  let engBuf:ArrayBuffer|undefined;
  if(!warmWorker){
    const [coreBytes,engBytes]=await Promise.all([loadAsset("core.js"),loadAsset("eng.bin")]);
    if(!coreBytes.length||!engBytes.length)throw Error("Local OCR assets missing.");
    engBuf=engBytes.slice().buffer;
    warmUrl=URL.createObjectURL(new Blob([new TextDecoder().decode(coreBytes),"\n",workerCode],{type:"text/javascript"}));
    warmWorker=new Worker(warmUrl);
  }
  touchIdle();
  const worker=warmWorker;
  const id=++reqId;
  try{
    const tsv=await new Promise<string>((resolve,reject)=>{
      const timeout=setTimeout(()=>{releaseWorker();reject(Error("OCR timed out"))},timeoutMs);
      const onErr=()=>{clearTimeout(timeout);releaseWorker();reject(Error("OCR worker failed"))};
      const onMsg=({data}:{data:{id?:number,tsv?:string,error?:string}})=>{
        if(data.id!==id)return;
        clearTimeout(timeout);
        worker.removeEventListener("message",onMsg);
        worker.removeEventListener("error",onErr);
        data.error?reject(Error(data.error)):resolve(data.tsv||"");
      };
      worker.addEventListener("error",onErr,{once:true});
      worker.addEventListener("message",onMsg);
      const buf=new Uint8Array(prep.data.length);
      buf.set(prep.data as ArrayLike<number>);
      if(engBuf)worker.postMessage({id,img:{data:buf,width:prep.width,height:prep.height},eng:engBuf},[engBuf]);
      else worker.postMessage({id,img:{data:buf,width:prep.width,height:prep.height}});
    });
    touchIdle();
    const localLines=parseTsv(tsv,prep.width,prep.height);
    return localLines.map(l=>({
      text:l.text,
      box:[
        (x0+l.box[0]*cw)/W,
        (y0+l.box[1]*ch)/H,
        (x0+l.box[2]*cw)/W,
        (y0+l.box[3]*ch)/H,
      ] as [number,number,number,number]
    }));
  }catch(e){
    throw e;
  }
}
