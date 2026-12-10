import {createClient} from '@supabase/supabase-js';
import {createAdminClient} from '@/lib/supabase/client';
import {handleCreateDashboardUser,handleDeleteDashboardUser,handleListDashboardUsers,type DashboardUserDirectory} from '@/modules/admin/dashboard-users';
import {USERNAME_DOMAIN} from '@/modules/admin/dashboard-roles';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;

const deps={
  authenticate:async(token:string)=>{
    const db=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_PUBLISHABLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error}=await db.auth.getUser(token);return error?null:data.user?.id??null;
  },
  directory:():DashboardUserDirectory=>{
    const db=createAdminClient();
    return {
      roleOf:async(tenant,user)=>{
        const {data,error}=await db.from('tenant_memberships').select('role').eq('tenant_id',tenant).eq('user_id',user).maybeSingle();
        if(error)throw new Error('Membership lookup failed');
        return data?.role??null;
      },
      members:async tenant=>{
        const {data,error}=await db.from('tenant_memberships').select('user_id,role').eq('tenant_id',tenant);
        if(error)throw new Error('Membership lookup failed');
        return (data??[]).map(row=>({user:row.user_id as string,role:row.role as string}));
      },
      account:async user=>{
        const {data,error}=await db.auth.admin.getUserById(user);
        if(error||!data.user)return null;
        const email=data.user.email??null;
        const username=typeof data.user.user_metadata?.username==='string'?data.user.user_metadata.username
          :email?.endsWith(`@${USERNAME_DOMAIN}`)?email.slice(0,-USERNAME_DOMAIN.length-1):null;
        return {email,username,createdAt:data.user.created_at??null,lastSignInAt:data.user.last_sign_in_at??null};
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
      removeMember:async(tenant,user)=>{
        const {error}=await db.from('tenant_memberships').delete().eq('tenant_id',tenant).eq('user_id',user);
        if(error)throw new Error('Membership removal failed');
      },
      membershipCount:async user=>{
        const {count,error}=await db.from('tenant_memberships').select('user_id',{count:'exact',head:true}).eq('user_id',user);
        if(error)throw new Error('Membership lookup failed');
        return count??0;
      },
      removeAccount:async user=>{
        const {error}=await db.auth.admin.deleteUser(user);
        if(!error)return;
        // Replies and reviews they made still point at this account: keep it for that
        // history, but block sign-in for good and free the username for reuse.
        const disabled=await db.auth.admin.updateUserById(user,{email:`removed-${user}@${USERNAME_DOMAIN}`,ban_duration:'876000h',user_metadata:{username:null,removed:true}});
        if(disabled.error)throw new Error('Account removal failed');
      },
    };
  },
};
export async function GET(request:Request){return handleListDashboardUsers(request,deps);}
export async function POST(request:Request){return handleCreateDashboardUser(request,deps);}
export async function DELETE(request:Request){return handleDeleteDashboardUser(request,deps);}
