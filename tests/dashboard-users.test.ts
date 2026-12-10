import {afterEach,describe,expect,it,vi} from 'vitest';
import {handleCreateDashboardUser,type DashboardUserDirectory} from '../src/modules/admin/dashboard-users';
import {canOpenView,loginEmail,usernameEmail} from '../src/modules/admin/dashboard-roles';

const tenant='11111111-1111-4111-8111-111111111111',otherTenant='22222222-2222-4222-8222-222222222222';
const admin='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',agent='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',created='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const secret='Correct-Horse-9';

function setup(options:{taken?:boolean;memberFails?:boolean}={}){
  // Roles per business: the admin manages only the first business, the agent only works in it.
  const roles:Record<string,Record<string,string>>={[tenant]:{[admin]:'owner',[agent]:'agent'},[otherTenant]:{[agent]:'admin'}};
  const accounts:Array<{email:string;password:string;username:string}>=[];const members:Array<[string,string,string]>=[];const removed:string[]=[];
  const directory:DashboardUserDirectory={
    roleOf:async(t,u)=>roles[t]?.[u]??null,
    createAccount:async(email,password,username)=>{if(options.taken)return 'taken';accounts.push({email,password,username});return {id:created};},
    addMember:async(t,u,role)=>{if(options.memberFails)throw new Error('insert failed');members.push([t,u,role]);},
    removeAccount:async u=>{removed.push(u);},
  };
  const tokens:Record<string,string>={'admin-token':admin,'agent-token':agent};
  const call=(body:unknown,token:string|null='admin-token')=>handleCreateDashboardUser(new Request('https://example.test/api/dashboard/users',{method:'POST',
    headers:token?{authorization:`Bearer ${token}`}:{},body:typeof body==='string'?body:JSON.stringify(body)}),{authenticate:async t=>tokens[t]??null,directory:()=>directory});
  return {call,accounts,members,removed};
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
    expect(members).toEqual([[tenant,created,'agent']]);
    for(const log of logs)expect(log).not.toHaveBeenCalled();
    const second=setup();expect((await second.call({...valid,role:'admin'})).status).toBe(201);expect(second.members).toEqual([[tenant,created,'admin']]);
  });
  it('requires a valid session',async()=>{
    for(const token of [null,'forged-token']){const {call,accounts}=setup();expect((await call(valid,token)).status).toBe(401);expect(accounts).toEqual([]);}
  });
  it('lets only owners and admins of the same business add users',async()=>{
    // An agent cannot add users, and an admin of one business cannot add users to another.
    for(const [token,target] of [['agent-token',tenant],['admin-token',otherTenant]] as const){
      const {call,accounts,members}=setup();const response=await call({...valid,tenant:target},token);
      expect(response.status).toBe(403);expect(accounts).toEqual([]);expect(members).toEqual([]);
    }
    const {call,members}=setup();expect((await call({...valid,tenant:otherTenant},'agent-token')).status).toBe(201);expect(members).toEqual([[otherTenant,created,'agent']]);
  });
  it('never creates owners and rejects unusable usernames or passwords',async()=>{
    for(const body of [{...valid,role:'owner'},{...valid,role:'viewer'},{...valid,username:'ab'},{...valid,username:'sara maadi'},{...valid,username:'سارة'},{...valid,username:'.sara'},
      {...valid,password:'short'},{...valid,password:'x'.repeat(73)},{...valid,extra:true},'not json']){
      const {call,accounts}=setup();expect((await call(body)).status).toBe(400);expect(accounts).toEqual([]);
    }
  });
  it('reports a taken username without adding anyone',async()=>{
    const {call,members}=setup({taken:true});const response=await call(valid);
    expect(response.status).toBe(409);expect((await response.json()).error).toMatch(/already taken/);expect(members).toEqual([]);
  });
  it('removes the new account when its access cannot be saved',async()=>{
    const {call,removed}=setup({memberFails:true});expect((await call(valid)).status).toBe(502);expect(removed).toEqual([created]);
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
