import { createMessagingRuntime } from '@/modules/messaging/runtime';
import { drainMessages } from '@/modules/messaging/process-incoming-message';
import { equalSecret } from '@/modules/whatsapp/security';
import { runListExports } from '@/modules/integrations/list-export-runtime';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export async function POST(request:Request) {
  const secret=process.env.CRON_SECRET;
  if(!secret || secret.length<32)return new Response('Not configured',{status:503});
  if(!equalSecret(request.headers.get('authorization')??'',`Bearer ${secret}`))return new Response('Unauthorized',{status:401});
  let results:string[];
  try{results=await drainMessages(createMessagingRuntime(),3);}
  catch{console.error('message_worker_failed');return new Response('Worker unavailable',{status:503});}
  // Customer replies come first; a Microsoft List problem never affects them.
  let exports:string[]=[];
  try{exports=await runListExports();}catch{console.error('list_export_failed');}
  return Response.json({results,exports});
}
// Vercel Cron sends GET. Same authentication and behavior as POST.
export const GET=POST;
