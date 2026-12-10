import {createClient} from '@supabase/supabase-js';
import {GeoLocations} from '@/modules/ai/branch-location';
import {handleBranchLocationLookup} from '@/modules/admin/branch-location-lookup';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=15;
const locations=new GeoLocations();
export async function POST(request:Request){
  return handleBranchLocationLookup(request,{
    authenticate:async token=>{
      const db=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_PUBLISHABLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
      const {data,error}=await db.auth.getUser(token);return error?null:data.user?.id??null;
    },
    pin:url=>locations.pin(url),
  });
}
