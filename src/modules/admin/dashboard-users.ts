import {z} from 'zod';
import {dashboardRoles,isAdminRole,normalizeUsername,usernameEmail,usernamePattern,type DashboardRole} from './dashboard-roles';

const requestSchema=z.object({
  tenant:z.uuid(),
  username:z.string().max(64).transform(normalizeUsername).pipe(z.string().regex(usernamePattern)),
  // Supabase hashes with bcrypt, which reads at most 72 bytes.
  password:z.string().min(8).refine(value=>new TextEncoder().encode(value).length<=72),
  role:z.enum(dashboardRoles),
}).strict();

export interface DashboardUserDirectory {
  /** The caller's role in this business, or null when they are not a member. */
  roleOf(tenant:string,user:string):Promise<string|null>;
  /** Create a confirmed sign-in account, or report that the address is already used. */
  createAccount(email:string,password:string,username:string):Promise<{id:string}|'taken'>;
  addMember(tenant:string,user:string,role:DashboardRole):Promise<void>;
  /** Undo an account whose membership could not be saved. */
  removeAccount(user:string):Promise<void>;
}

/**
 * Create a dashboard user for one business. Only that business's owners and
 * admins may do this, the new role is never owner, and the password is never
 * echoed or logged.
 */
export async function handleCreateDashboardUser(request:Request,deps:{
  authenticate:(token:string)=>Promise<string|null>;
  directory:()=>DashboardUserDirectory;
}){
  const respond=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
  const authorization=request.headers.get('authorization')??'';
  if(!authorization.startsWith('Bearer '))return respond({error:'Please sign in again.'},401);
  let actor:string|null;
  try{actor=await deps.authenticate(authorization.slice(7));}catch{return respond({error:'Could not verify your session.'},401);}
  if(!actor)return respond({error:'Please sign in again.'},401);
  let input:z.infer<typeof requestSchema>;
  try{
    const text=await request.text();
    if(text.length>2000)throw new Error();
    const parsed=requestSchema.safeParse(JSON.parse(text));
    if(!parsed.success){
      const field=parsed.error.issues[0]?.path[0];
      return respond({error:field==='username'?'Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores.'
        :field==='password'?'Passwords need 8 to 72 characters.':'Choose a valid role and business.'},400);
    }
    input=parsed.data;
  }catch{return respond({error:'Invalid user request.'},400);}
  let directory:DashboardUserDirectory;
  try{
    directory=deps.directory();
    if(!isAdminRole(await directory.roleOf(input.tenant,actor)))return respond({error:'Only admins can add users to this business.'},403);
  }catch{return respond({error:'Could not check your access. Please try again.'},503);}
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
