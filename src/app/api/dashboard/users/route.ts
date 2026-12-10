import {createClient} from '@supabase/supabase-js';
import {createAdminClient} from '@/lib/supabase/client';
import {handleCreateDashboardUser} from '@/modules/admin/dashboard-users';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;
export async function POST(request:Request){
  return handleCreateDashboardUser(request,{
    authenticate:async token=>{
      const db=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_PUBLISHABLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
      const {data,error}=await db.auth.getUser(token);return error?null:data.user?.id??null;
    },
    directory:()=>{
      const db=createAdminClient();
      return {
        roleOf:async(tenant,user)=>{
          const {data,error}=await db.from('tenant_memberships').select('role').eq('tenant_id',tenant).eq('user_id',user).maybeSingle();
          if(error)throw new Error('Membership lookup failed');
          return data?.role??null;
        },
        createAccount:async(email,password,username)=>{
          const {data,error}=await db.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{username}});
          if(error?.code==='email_exists'||error?.status===422&&/already/i.test(error.message))return 'taken';
          if(error||!data.user)throw new Error('Account creation failed');
          return {id:data.user.id};
        },
        addMember:async(tenant,user,role)=>{
          const {error}=await db.from('tenant_memberships').insert({tenant_id:tenant,user_id:user,role});
          if(error)throw new Error('Membership creation failed');
        },
        removeAccount:async user=>{
          const {error}=await db.auth.admin.deleteUser(user);
          if(error)throw new Error('Account removal failed');
        },
      };
    },
  });
}
