import {describe,expect,it,vi} from 'vitest';
import {exportListRows,ListExportError,listMobile,listRow,MicrosoftListExporter,readMicrosoftListConfig,type ListExportRepository,type ListExportRow} from '../src/modules/integrations/microsoft-list';

const tenant='11111111-1111-4111-8111-111111111111';
const env={MICROSOFT_LIST_ENABLED:'true',MICROSOFT_ENTRA_TENANT_ID:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',MICROSOFT_GRAPH_CLIENT_ID:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  MICROSOFT_GRAPH_CLIENT_SECRET:'synthetic-client-secret-value',MICROSOFT_LIST_SITE_ID:'example-my.sharepoint.com,cccccccc-cccc-4ccc-8ccc-cccccccccccc,dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  MICROSOFT_LIST_ID:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'};
const row:ListExportRow={id:'r1',tenant_id:tenant,lease_token:'l1',kind:'complaint',customer_name:'Synthetic Customer',mobile:'201000000009',details:'Synthetic summary',requested_at:'2026-12-09T08:30:00.000Z'};
// A list made in the Microsoft Lists app: internal names differ from what staff see.
const columns={value:[{name:'Title',displayName:'Title'},{name:'field_1',displayName:'Customer Name'},{name:'field_2',displayName:'Mobile'},{name:'field_3',displayName:'Request Date'},{name:'field_4',displayName:' request details '}]};
function graph(itemResponse:()=>Response|Promise<Response>,columnList=columns){
  return vi.fn<typeof fetch>(async url=>{
    const href=String(url);
    if(href.startsWith('https://login.microsoftonline.com/'))return Response.json({access_token:'synthetic-token',expires_in:3600});
    if(href.includes('/columns'))return Response.json(columnList);
    return itemResponse();
  });
}

describe('Microsoft List settings',()=>{
  it('is off unless enabled, and names missing settings without revealing values',()=>{
    expect(readMicrosoftListConfig({})).toBeNull();
    expect(readMicrosoftListConfig({...env,MICROSOFT_LIST_ENABLED:'false'})).toBeNull();
    expect(readMicrosoftListConfig(env)).toMatchObject({listId:env.MICROSOFT_LIST_ID,siteId:env.MICROSOFT_LIST_SITE_ID});
    try{readMicrosoftListConfig({...env,MICROSOFT_GRAPH_CLIENT_SECRET:'short',MICROSOFT_LIST_ID:'not-an-id'});throw new Error('accepted');}
    catch(e){expect(String(e)).toContain('MICROSOFT_GRAPH_CLIENT_SECRET');expect(String(e)).toContain('MICROSOFT_LIST_ID');expect(String(e)).not.toContain('short');}
  });
  it('writes each request type, Egyptian mobiles in local form, and the request time',()=>{
    expect(listRow(row)).toEqual({Title:'Complaint','Customer Name':'Synthetic Customer',Mobile:'01000000009','Request Date':'2026-12-09T08:30:00.000Z','Request Details':'Synthetic summary'});
    expect(['callback','unanswered_question','job_application'].map(kind=>listRow({...row,kind:kind as ListExportRow['kind'],details:' '}))).toEqual(
      ['Callback request','Unanswered question','Job application'].map(title=>expect.objectContaining({Title:title,'Request Details':title})));
    expect([listMobile('201112223334'),listMobile('971501234567')]).toEqual(['01112223334','+971501234567']);
  });
});

describe('adding a row',()=>{
  it('signs in once, maps columns by their display names, and returns the new item id',async()=>{
    const fetcher=graph(()=>Response.json({id:'42'},{status:201}));
    const exporter=new MicrosoftListExporter(readMicrosoftListConfig(env)!,fetcher);
    expect(await exporter.add(row)).toBe('42');expect(await exporter.add(row)).toBe('42');
    const urls=fetcher.mock.calls.map(call=>String(call[0]));
    expect(urls.filter(url=>url.includes('login.microsoftonline.com'))).toHaveLength(1);
    expect(urls.filter(url=>url.includes('/columns'))).toHaveLength(1);
    const post=fetcher.mock.calls.find(call=>String(call[0]).endsWith('/items'))!;
    expect(String(post[0])).toBe(`https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(env.MICROSOFT_LIST_SITE_ID)}/lists/${env.MICROSOFT_LIST_ID}/items`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({fields:{Title:'Complaint',field_1:'Synthetic Customer',field_2:'01000000009',field_3:'2026-12-09T08:30:00.000Z',field_4:'Synthetic summary'}});
    const token=fetcher.mock.calls[0][1]!.body as URLSearchParams;
    expect(token.get('grant_type')).toBe('client_credentials');expect(token.get('scope')).toBe('https://graph.microsoft.com/.default');
  });
  it('writes nothing when a column is missing, and says which one',async()=>{
    const fetcher=graph(()=>Response.json({id:'1'}),{value:columns.value.filter(c=>c.displayName!=='Mobile')});
    await expect(new MicrosoftListExporter(readMicrosoftListConfig(env)!,fetcher).add(row)).rejects.toMatchObject({outcome:'retry',code:'list_column_missing_mobile'});
    expect(fetcher.mock.calls.some(call=>String(call[0]).endsWith('/items'))).toBe(false);
  });
  it.each([
    [()=>Response.json({},{status:429}),'retry','graph_items_http_429'],
    [()=>Response.json({},{status:403}),'retry','graph_items_http_403'],
    [()=>Response.json({},{status:400}),'retry','graph_items_http_400'],
    [()=>Response.json({},{status:409}),'failed','graph_items_http_409'],
    [()=>Response.json({},{status:503}),'needs_review','graph_items_http_503'],
    [()=>{throw new Error('Synthetic timeout');},'needs_review','graph_outcome_unknown'],
    [()=>Response.json({},{status:201}),'needs_review','graph_response_unknown'],
  ] as const)('classifies each Graph outcome so a row that may exist is never sent again (%#)',async(response,outcome,code)=>{
    await expect(new MicrosoftListExporter(readMicrosoftListConfig(env)!,graph(response)).add(row)).rejects.toMatchObject({outcome,code});
  });
  it('treats a failed sign-in as safe to retry',async()=>{
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json({error:"invalid_client"},{status:401}));
    await expect(new MicrosoftListExporter(readMicrosoftListConfig(env)!,fetcher).add(row)).rejects.toMatchObject({outcome:'retry',code:'graph_token_http_401'});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('export run',()=>{
  function repository(rows:ListExportRow[]){
    const finish=vi.fn<ListExportRepository['finish']>(async()=>{});
    return {finish,repo:{claim:vi.fn(async()=>rows.shift()??null),finish} satisfies ListExportRepository};
  }
  it('settles every row it claims with the right outcome',async()=>{
    const {repo,finish}=repository([row,{...row,id:'r2'},{...row,id:'r3'}]);
    const add=vi.fn().mockResolvedValueOnce('7').mockRejectedValueOnce(new ListExportError('retry','graph_items_http_429')).mockRejectedValueOnce(new Error('bug'));
    expect(await exportListRows({tenantId:tenant,repository:repo,exporter:{add}})).toEqual(['sent','retry','needs_review']);
    expect(finish.mock.calls.map(call=>[call[0].id,call[1],call[2],call[3]])).toEqual([['r1','sent','7',null],['r2','retry',null,'graph_items_http_429'],['r3','needs_review',null,'export_unknown_error']]);
  });
  it('never exports another tenant’s row and stops within its time budget',async()=>{
    const {repo,finish}=repository([{...row,tenant_id:'22222222-2222-4222-8222-222222222222'}]);const add=vi.fn();
    expect(await exportListRows({tenantId:tenant,repository:repo,exporter:{add}})).toEqual(['failed']);
    expect(add).not.toHaveBeenCalled();expect(finish).toHaveBeenCalledWith(expect.anything(),'failed',null,'tenant_mismatch');
    let time=0;const slow=repository([row,{...row,id:'r2'}]);
    expect(await exportListRows({tenantId:tenant,repository:slow.repo,exporter:{add:async()=>{time+=30000;return '1';}}},3,20000,()=>time)).toEqual(['sent']);
  });
});
