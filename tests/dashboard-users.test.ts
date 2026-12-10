import {afterEach,describe,expect,it,vi} from 'vitest';
import {handleCreateDashboardUser,handleDeleteDashboardUser,handleListDashboardUsers,type DashboardUserDirectory} from '../src/modules/admin/dashboard-users';
import {canOpenView,loginEmail,usernameEmail} from '../src/modules/admin/dashboard-roles';

const tenant='11111111-1111-4111-8111-111111111111',otherTenant='22222222-2222-4222-8222-222222222222';
const admin='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',agent='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',created='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const colleague='dddddddd-dddd-4ddd-8ddd-dddddddddddd',owner='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const secret='Correct-Horse-9';

function setup(options:{taken?:boolean;memberFails?:boolean}={}){
  // The admin manages only the first business; the agent works there and administers the other one.
  const memberships:Array<{tenant:string;user:string;role:string}>=[
    {tenant,user:owner,role:'owner'},{tenant,user:admin,role:'admin'},{tenant,user:agent,role:'agent'},{tenant,user:colleague,role:'admin'},
    {tenant:otherTenant,user:agent,role:'admin'}];
  const accounts:Array<{email:string;password:string;username:string}>=[];const removed:string[]=[];
  const directory:DashboardUserDirectory={
    roleOf:async(t,u)=>memberships.find(m=>m.tenant===t&&m.user===u)?.role??null,
    members:async t=>memberships.filter(m=>m.tenant===t).map(m=>({user:m.user,role:m.role})),
    account:async u=>({email:u===owner?'owner@example.com':usernameEmail(`user-${u.slice(0,4)}`),username:u===owner?null:`user-${u.slice(0,4)}`,createdAt:null,lastSignInAt:null}),
    createAccount:async(email,password,username)=>{if(options.taken)return 'taken';accounts.push({email,password,username});return {id:created};},
    addMember:async(t,u,role)=>{if(options.memberFails)throw new Error('insert failed');memberships.push({tenant:t,user:u,role});},
    removeMember:async(t,u)=>{memberships.splice(memberships.findIndex(m=>m.tenant===t&&m.user===u),1);},
    membershipCount:async u=>memberships.filter(m=>m.user===u).length,
    removeAccount:async u=>{removed.push(u);},
  };
  const tokens:Record<string,string>={'admin-token':admin,'agent-token':agent};
  const deps={authenticate:async(t:string)=>tokens[t]??null,directory:()=>directory};
  const request=(method:string,body?:unknown,token:string|null='admin-token',query='')=>new Request(`https://example.test/api/dashboard/users${query}`,{method,
    headers:token?{authorization:`Bearer ${token}`}:{},body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)});
  const call=(body:unknown,token:string|null='admin-token')=>handleCreateDashboardUser(request('POST',body,token),deps);
  const list=(t=tenant,token:string|null='admin-token')=>handleListDashboardUsers(request('GET',undefined,token,`?tenant=${t}`),deps);
  const remove=(user:string,t=tenant,token:string|null='admin-token')=>handleDeleteDashboardUser(request('DELETE',{tenant:t,user},token),deps);
  const members=()=>memberships.filter(m=>m.user===created).map(m=>[m.tenant,m.user,m.role]);
  return {call,list,remove,accounts,members,memberships,removed};
}
const valid={tenant,username:'  Sara.Maadi ',password:secret,role:'agent'};

describe('creating dashboard users',()=>{
  afterEach(()=>vi.restoreAllMocks());
  it('creates a confirmed account under the username and gives it the chosen role in that business only',async()=>{
    const logs=[vi.spyOn(console,'log'),vi.spyOn(console,'error'),vi.spyOn(console,'warn'),vi.spyOn(console,'info')];
    const {call,accounts,members}=setup();
    const response=await call(valid);
    expect(response.status).toBe(201);
    const text=await response.text();
    expect(JSON.parse(text)).toEqual({username:'sara.maadi',role:'agent'});
    expect(text).not.toContain(secret);
    expect(accounts).toEqual([{email:'sara.maadi@users.queuesolutions.invalid',password:secret,username:'sara.maadi'}]);
    expect(members()).toEqual([[tenant,created,'agent']]);
    for(const log of logs)expect(log).not.toHaveBeenCalled();
    const second=setup();expect((await second.call({...valid,role:'admin'})).status).toBe(201);expect(second.members()).toEqual([[tenant,created,'admin']]);
  });
  it('requires a valid session',async()=>{
    for(const token of [null,'forged-token']){const {call,accounts}=setup();expect((await call(valid,token)).status).toBe(401);expect(accounts).toEqual([]);}
  });
  it('lets only owners and admins of the same business add users',async()=>{
    // An agent cannot add users, and an admin of one business cannot add users to another.
    for(const [token,target] of [['agent-token',tenant],['admin-token',otherTenant]] as const){
      const {call,accounts,members}=setup();const response=await call({...valid,tenant:target},token);
      expect(response.status).toBe(403);expect(accounts).toEqual([]);expect(members()).toEqual([]);
    }
    const {call,members}=setup();expect((await call({...valid,tenant:otherTenant},'agent-token')).status).toBe(201);expect(members()).toEqual([[otherTenant,created,'agent']]);
  });
  it('never creates owners and rejects unusable usernames or passwords',async()=>{
    for(const body of [{...valid,role:'owner'},{...valid,role:'viewer'},{...valid,username:'ab'},{...valid,username:'sara maadi'},{...valid,username:'سارة'},{...valid,username:'.sara'},
      {...valid,password:'short'},{...valid,password:'x'.repeat(73)},{...valid,extra:true},'not json']){
      const {call,accounts}=setup();expect((await call(body)).status).toBe(400);expect(accounts).toEqual([]);
    }
  });
  it('reports a taken username without adding anyone',async()=>{
    const {call,members}=setup({taken:true});const response=await call(valid);
    expect(response.status).toBe(409);expect((await response.json()).error).toMatch(/already taken/);expect(members()).toEqual([]);
  });
  it('removes the new account when its access cannot be saved',async()=>{
    const {call,removed}=setup({memberFails:true});expect((await call(valid)).status).toBe(502);expect(removed).toEqual([created]);
  });
});

describe('managing dashboard users',()=>{
  it('lists everyone with access to the business, owners first, without any password',async()=>{
    const {list}=setup();const response=await list();expect(response.status).toBe(200);
    const text=await response.text();expect(text).not.toMatch(/password/i);
    const {users}=JSON.parse(text) as {users:Array<{id:string;name:string;role:string;you:boolean}>};
    expect(users.map(u=>[u.role,u.you])).toEqual([['owner',false],['admin',true],['admin',false],['agent',false]]);
    expect(users[0].name).toBe('owner@example.com');expect(users.find(u=>u.id===agent)?.name).toBe('user-bbbb');
  });
  it('shows and changes users only for owners and admins of that same business',async()=>{
    const {list,remove,memberships}=setup();
    for(const [t,token] of [[tenant,'agent-token'],[otherTenant,'admin-token']] as const){
      expect((await list(t,token)).status).toBe(403);expect((await remove(colleague,t,token)).status).toBe(403);
    }
    for(const token of [null,'forged-token'])expect((await list(tenant,token)).status).toBe(401);
    expect((await list('not-a-tenant')).status).toBe(400);
    expect(memberships.filter(m=>m.user===colleague)).toHaveLength(1);
  });
  it('deletes a user: their access ends and their sign-in is removed',async()=>{
    const {remove,memberships,removed}=setup();
    const response=await remove(colleague);expect(response.status).toBe(200);
    expect(memberships.some(m=>m.user===colleague)).toBe(false);expect(removed).toEqual([colleague]);
  });
  it('keeps the sign-in of someone who still belongs to another business',async()=>{
    const {remove,memberships,removed}=setup();
    expect((await remove(agent)).status).toBe(200);
    expect(memberships.filter(m=>m.user===agent)).toEqual([{tenant:otherTenant,user:agent,role:'admin'}]);expect(removed).toEqual([]);
  });
  it('never deletes the owner, the signed-in admin themself, or someone outside the business',async()=>{
    const {remove,memberships,removed}=setup();
    expect((await remove(owner)).status).toBe(409);expect((await remove(admin)).status).toBe(409);
    expect((await remove(created)).status).toBe(404);expect((await remove('not-a-user')).status).toBe(400);
    expect(memberships).toHaveLength(5);expect(removed).toEqual([]);
  });
});

describe('dashboard sign-in and pages',()=>{
  it('signs usernames in through their account address and leaves emails as typed',()=>{
    expect(loginEmail(' Sara.Maadi ')).toBe(usernameEmail('sara.maadi'));
    expect(loginEmail(' owner@example.com ')).toBe('owner@example.com');
  });
  it('gives admins every page and everyone else only the Inbox and Blacklist',()=>{
    for(const view of ['knowledge','inbox','blacklist','analytics','recommendations'] as const){
      expect(canOpenView(['owner'],view)).toBe(true);expect(canOpenView(['agent','admin'],view)).toBe(true);
      expect(canOpenView(['agent'],view)).toBe(view==='inbox'||view==='blacklist');
      expect(canOpenView([],view)).toBe(view==='inbox'||view==='blacklist');
    }
  });
});
