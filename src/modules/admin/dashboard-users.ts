import {z} from 'zod';
import {dashboardRoles,isAdminRole,normalizeUsername,usernameEmail,usernamePattern,type DashboardRole} from './dashboard-roles';

const createSchema=z.object({
  tenant:z.uuid(),
  username:z.string().max(64).transform(normalizeUsername).pipe(z.string().regex(usernamePattern)),
  // Supabase hashes with bcrypt, which reads at most 72 bytes.
  password:z.string().min(8).refine(value=>new TextEncoder().encode(value).length<=72),
  role:z.enum(dashboardRoles),
}).strict();
const deleteSchema=z.object({tenant:z.uuid(),user:z.uuid()}).strict();

export type DashboardAccount={email:string|null;username:string|null;createdAt:string|null;lastSignInAt:string|null};
export type DashboardUser={id:string;name:string;role:string;you:boolean;createdAt:string|null;lastSignInAt:string|null};

export interface DashboardUserDirectory {
  /** The caller's role in this business, or null when they are not a member. */
  roleOf(tenant:string,user:string):Promise<string|null>;
  /** Everyone with access to this business. */
  members(tenant:string):Promise<Array<{user:string;role:string}>>;
  account(user:string):Promise<DashboardAccount|null>;
  /** Create a confirmed sign-in account, or report that the address is already used. */
  createAccount(email:string,password:string,username:string):Promise<{id:string}|'taken'>;
  addMember(tenant:string,user:string,role:DashboardRole):Promise<void>;
  removeMember(tenant:string,user:string):Promise<void>;
  /** How many businesses this person can still open. */
  membershipCount(user:string):Promise<number>;
  /** Delete the sign-in, or permanently disable it and free its username when their past actions still refer to it. */
  removeAccount(user:string):Promise<void>;
}

type Deps={authenticate:(token:string)=>Promise<string|null>;directory:()=>DashboardUserDirectory};
const respond=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

/** The signed-in caller, when they own or administer this business. */
async function administrator(request:Request,deps:Deps,tenant:string):Promise<{actor:string;directory:DashboardUserDirectory}|Response>{
  const authorization=request.headers.get('authorization')??'';
  if(!authorization.startsWith('Bearer '))return respond({error:'Please sign in again.'},401);
  let actor:string|null;
  try{actor=await deps.authenticate(authorization.slice(7));}catch{return respond({error:'Could not verify your session.'},401);}
  if(!actor)return respond({error:'Please sign in again.'},401);
  try{
    const directory=deps.directory();
    if(!isAdminRole(await directory.roleOf(tenant,actor)))return respond({error:'Only admins can manage users of this business.'},403);
    return {actor,directory};
  }catch{return respond({error:'Could not check your access. Please try again.'},503);}
}
async function body(request:Request){
  const text=await request.text();
  if(text.length>2000)throw new Error('Too large');
  return JSON.parse(text) as unknown;
}
export function displayName(account:DashboardAccount|null){
  return account?.username??account?.email??'Unknown user';
}

/** List the business's dashboard users for its owners and admins. Passwords are never stored or returned. */
export async function handleListDashboardUsers(request:Request,deps:Deps){
  const tenant=z.uuid().safeParse(new URL(request.url).searchParams.get('tenant'));
  if(!tenant.success)return respond({error:'Choose a valid business.'},400);
  const access=await administrator(request,deps,tenant.data);if(access instanceof Response)return access;
  try{
    const members=await access.directory.members(tenant.data);
    const users=await Promise.all(members.map(async member=>{
      const account=await access.directory.account(member.user);
      return {id:member.user,name:displayName(account),role:member.role,you:member.user===access.actor,
        createdAt:account?.createdAt??null,lastSignInAt:account?.lastSignInAt??null} satisfies DashboardUser;
    }));
    const order=['owner','admin','agent','viewer'];
    users.sort((a,b)=>order.indexOf(a.role)-order.indexOf(b.role)||a.name.localeCompare(b.name));
    return respond({users});
  }catch{return respond({error:'Could not load users. Please try again.'},502);}
}

/**
 * Create a dashboard user for one business. Only that business's owners and
 * admins may do this, the new role is never owner, and the password is never
 * echoed or logged.
 */
export async function handleCreateDashboardUser(request:Request,deps:Deps){
  let input:z.infer<typeof createSchema>;
  try{
    const parsed=createSchema.safeParse(await body(request));
    if(!parsed.success){
      const field=parsed.error.issues[0]?.path[0];
      return respond({error:field==='username'?'Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores.'
        :field==='password'?'Passwords need 8 to 72 characters.':'Choose a valid role and business.'},400);
    }
    input=parsed.data;
  }catch{return respond({error:'Invalid user request.'},400);}
  const access=await administrator(request,deps,input.tenant);if(access instanceof Response)return access;
  const {directory}=access;
  let account:{id:string}|'taken';
  try{account=await directory.createAccount(usernameEmail(input.username),input.password,input.username);}
  catch{return respond({error:'Could not create the user. Please try again.'},502);}
  if(account==='taken')return respond({error:'That username is already taken. Choose another one.'},409);
  try{await directory.addMember(input.tenant,account.id,input.role);}
  catch{
    try{await directory.removeAccount(account.id);}catch{/* An account without a membership opens nothing. */}
    return respond({error:'Could not give the user access. Please try again.'},502);
  }
  return respond({username:input.username,role:input.role},201);
}

/**
 * Remove someone from the business. Access ends at once because every page and
 * database check reads the membership. Their sign-in is deleted too unless they
 * still belong to another business. Owners and the caller themself cannot be removed.
 */
export async function handleDeleteDashboardUser(request:Request,deps:Deps){
  let input:z.infer<typeof deleteSchema>;
  try{input=deleteSchema.parse(await body(request));}catch{return respond({error:'Invalid user request.'},400);}
  const access=await administrator(request,deps,input.tenant);if(access instanceof Response)return access;
  const {directory,actor}=access;
  if(input.user===actor)return respond({error:'You cannot delete your own user.'},409);
  try{
    const role=await directory.roleOf(input.tenant,input.user);
    if(!role)return respond({error:'This user no longer has access to this business.'},404);
    if(role==='owner')return respond({error:'The business owner cannot be deleted.'},409);
    await directory.removeMember(input.tenant,input.user);
  }catch{return respond({error:'Could not delete the user. Please try again.'},502);}
  try{if(await directory.membershipCount(input.user)===0)await directory.removeAccount(input.user);}
  catch{/* Without a membership the sign-in opens nothing; the access is already gone. */}
  return respond({deleted:input.user});
}
