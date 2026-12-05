import {createClient} from '@supabase/supabase-js';
import {readPilotConnection} from '@/config/whatsapp-connections';
import {handleDashboardMedia,loadMessageMedia} from '@/modules/admin/blacklist-image';
export const runtime='nodejs';
export const dynamic='force-dynamic';
/** Customer photos and voice notes for the inbox, fetched from Meta on demand and never stored. */
export async function GET(request:Request){
  const client=(token:string)=>createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_PUBLISHABLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:`Bearer ${token}`}}});
  return handleDashboardMedia(request,{
    authenticate:async token=>{const {data,error}=await client(token).auth.getUser(token);return !error&&!!data.user;},
    load:async(token,id)=>loadMessageMedia(client(token),id,readPilotConnection()),
  });
}
