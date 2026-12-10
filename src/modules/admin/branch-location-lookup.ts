import type {Point} from '../ai/branch-location';

/**
 * Read a branch's exact coordinates from its Google Maps link for the dashboard.
 * Only signed-in users can ask, and the resolver itself follows Google Maps
 * hosts only, so this cannot be used to fetch arbitrary addresses.
 */
export async function handleBranchLocationLookup(request:Request,deps:{
  authenticate:(token:string)=>Promise<string|null>;
  pin:(url:string)=>Promise<Point|null>;
}){
  const respond=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
  const authorization=request.headers.get('authorization')??'';
  if(!authorization.startsWith('Bearer '))return respond({error:'Please sign in again.'},401);
  try{if(!await deps.authenticate(authorization.slice(7)))return respond({error:'Please sign in again.'},401);}
  catch{return respond({error:'Could not verify your session.'},401);}
  let url:string;
  try{
    const text=await request.text();if(text.length>3000)throw new Error('Too large');
    const body=JSON.parse(text) as {url?:unknown};
    if(typeof body.url!=='string'||!body.url.trim())throw new Error('Missing link');
    url=body.url.trim();
  }catch{return respond({error:'Paste a Google Maps link first.'},400);}
  const found=await deps.pin(url).catch(()=>null);
  return respond(found?{found:true,latitude:found.latitude,longitude:found.longitude}:{found:false});
}
