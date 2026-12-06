import { describe, expect, it } from 'vitest';
import { branchFields, emptyBranch, starterFaqs, validateBranch, validateFaq } from '../src/modules/knowledge/questionnaire';

describe('business knowledge approval', () => {
  it('starts with blank answers and stable tenant-scoped starter identities', async () => {
    const first = await starterFaqs('tenant-a');
    expect(first).toHaveLength(12);
    expect(first.every(f => f.answer === '' && !f.is_published)).toBe(true);
    expect(await starterFaqs('tenant-a')).toEqual(first);
    expect((await starterFaqs('tenant-b')).map(f => f.id)).not.toEqual(first.map(f => f.id));
  });
  it('allows blank drafts but never approves blank answers', async () => {
    const [faq] = await starterFaqs('tenant-a');
    expect(() => validateFaq(faq, false)).not.toThrow();
    expect(() => validateFaq({ ...faq, answer: ' \n ' }, true)).toThrow('Add an answer');
    expect(() => validateFaq({ ...faq, answer: 'نرحب بكم' }, true)).not.toThrow();
  });
  it('keeps branch and map answers blank and requires essential facts for approval', () => {
    expect(branchFields).toEqual([
      ['name','What is this branch called?'],['city','Which city is this branch in?'],['nameAr','Arabic name, shown in Arabic chats'],['cityAr','Arabic city or area, shown in Arabic chats'],['address','What is the full street address?'],
      ['hours','Working hours'],['mapsUrl','What is the Google Maps link for this location?'],
    ]);
    const branch = emptyBranch();
    expect(branch).toMatchObject({name:'',city:'',address:'',hours:'',btcEnabled:false,maintenanceEnabled:false,mapsUrl:''});
    expect(() => validateBranch(branch, false)).not.toThrow();
    expect(() => validateBranch(branch, true)).toThrow('branch name');
    expect(() => validateBranch({ ...branch, name: 'فرع اختبار', address: 'عنوان اختباري', hours: 'مواعيد اختبارية' }, true)).not.toThrow();
    const english = { ...branch, name: 'Test', nameAr: 'تست', address: 'Address', hours: 'Hours' };
    expect(() => validateBranch({ ...english, btcEnabled:true }, true)).toThrow('BTC working hours');
    expect(() => validateBranch({ ...english, maintenanceEnabled:true }, true)).toThrow('maintenance working hours');
  });
  it('needs the Arabic name and area before an English-named branch is approved, so Arabic chats never fall back to English', () => {
    const english = { ...emptyBranch(), name: 'IRAM Test', city: 'Test City', address: 'Address', hours: 'Hours' };
    expect(() => validateBranch(english, false)).not.toThrow();// Drafts may be saved without them.
    expect(() => validateBranch(english, true)).toThrow('Arabic name');
    expect(() => validateBranch({ ...english, nameAr: '   ' }, true)).toThrow('Arabic name');
    expect(() => validateBranch({ ...english, nameAr: 'ارم تست' }, true)).toThrow('Arabic area');
    expect(() => validateBranch({ ...english, nameAr: 'ارم تست', cityAr: 'مدينة تست' }, true)).not.toThrow();
    expect(() => validateBranch({ ...english, city: '', nameAr: 'ارم تست' }, true)).not.toThrow();// No area, nothing to translate.
    expect(() => validateBranch({ ...english, name: 'ارم تست', city: 'مدينة تست' }, true)).not.toThrow();// Already Arabic.
    expect(() => validateBranch({ ...english, name: 'TJH تست', city: 'مدينة تست' }, true)).not.toThrow();
  });
  it('accepts Google Maps share links but rejects executable and misleading URLs', () => {
    for (const mapsUrl of ['https://maps.app.goo.gl/example','https://www.google.com/maps/place/example','https://goo.gl/maps/example'])
      expect(() => validateBranch({ ...emptyBranch(), mapsUrl }, false)).not.toThrow();
    for (const mapsUrl of ['javascript:alert(1)','https://google.com.evil.test/maps','http://google.com/maps','https://user:pass@google.com/maps'])
      expect(() => validateBranch({ ...emptyBranch(), mapsUrl }, false)).toThrow('Google Maps');
  });
});

import { KnowledgeRepository } from '../src/modules/knowledge/repository';
import { KnowledgeEditor, gapFaqId } from '../src/modules/admin/knowledge-editor';
import type { SupabaseClient } from '@supabase/supabase-js';
import { vi } from 'vitest';

it('gives each tenant/message a stable FAQ identity and preserves an existing approved answer', async()=>{
  const id=await gapFaqId('tenant-a','message-1');
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  expect(await gapFaqId('tenant-a','message-1')).toBe(id);
  expect(await gapFaqId('tenant-b','message-1')).not.toBe(id);
  expect(await gapFaqId('tenant-a','message-2')).not.toBe(id);
  const saved={id,question:'Parking?',answer:'Confirmed parking information',is_published:true};
  const q={select:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn().mockResolvedValue({data:saved,error:null})};
  q.select.mockReturnValue(q);q.eq.mockReturnValue(q);
  const editor=new KnowledgeEditor({from:()=>q} as unknown as SupabaseClient);
  expect(await editor.faqForGap('tenant-a','message-1','Original question')).toEqual(saved);
  expect(q.eq).toHaveBeenCalledWith('tenant_id','tenant-a');expect(q.eq).toHaveBeenCalledWith('id',id);
  q.maybeSingle.mockResolvedValueOnce({data:null,error:null});
  expect(await editor.faqForGap('tenant-a','message-1','فيه ركنة؟')).toMatchObject({id,answer:'',is_published:false});
  q.maybeSingle.mockResolvedValueOnce({data:{...saved,deleted_at:'2026-09-17'},error:null});
  await expect(editor.faqForGap('tenant-a','message-1','Parking?')).rejects.toThrow('deleted');
});

it('excludes empty published answers and incomplete branches even if stored outside the editor', async () => {
  const makeQuery = (data: unknown[]) => {
    const query = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve) };
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query);query.order.mockReturnValue(query); return query;
  };
  const facts = makeQuery([
    { category: 'branch', value: emptyBranch() },
    { category: 'branch', value: { ...emptyBranch(), name: 'Test branch', address: 'Test address', hours: 'Test hours' } },
    { category: 'contact', value: 'Approved contact instructions' },
  ]);
  const faqs = makeQuery([{question:'Payments?', answer:'   '}, {question:'Services?', answer:'Approved test answer'}]);
  const db = { from: (table: string) => table === 'faqs' ? faqs : facts } as unknown as SupabaseClient;
  const result = await new KnowledgeRepository(db).published('tenant-a');
  expect(result.facts).toHaveLength(2); expect(result.faqs).toHaveLength(1);
  for (const query of [facts, faqs]) {
    expect(query.eq).toHaveBeenCalledWith('tenant_id','tenant-a');
    expect(query.eq).not.toHaveBeenCalledWith('locale',expect.anything());
    expect(query.eq).toHaveBeenCalledWith('is_published',true);
  }
  expect(facts.order).toHaveBeenNthCalledWith(1,'display_order',{ascending:true,nullsFirst:false});
  expect(facts.order).toHaveBeenNthCalledWith(2,'created_at');expect(facts.order).toHaveBeenNthCalledWith(3,'id');
});

it('does not report success when RLS or the network rejects a save', async () => {
  const query = { upsert: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: null, error: { code: '42501' } }) };
  query.upsert.mockReturnValue(query); query.select.mockReturnValue(query);
  const db = { from: () => query } as unknown as SupabaseClient;
  const [faq] = await starterFaqs('tenant-a');
  await expect(new KnowledgeEditor(db).saveFaq('tenant-a',faq,false)).rejects.toThrow('Could not save');
  expect(query.upsert).toHaveBeenCalledWith(expect.objectContaining({ tenant_id: 'tenant-a', answer: '', is_published: false }), { onConflict: 'id' });
  expect(query.upsert).not.toHaveBeenCalledWith(expect.objectContaining({locale:expect.anything()}),expect.anything());
});

it('keeps deleted starter FAQs out of the editor after reloading', async () => {
  const [starter] = await starterFaqs('tenant-a');
  const query = (data: unknown[]) => {
    const q = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve) };
    q.select.mockReturnValue(q); q.eq.mockReturnValue(q); q.order.mockReturnValue(q); return q;
  };
  const faqs = query([{ ...starter, deleted_at: '2026-09-15T12:00:00Z' }]);
  const facts = query([]);
  const db = { from: (table: string) => table === 'faqs' ? faqs : facts } as unknown as SupabaseClient;
  const result = await new KnowledgeEditor(db).load('tenant-a');
  expect(result.faqs).toHaveLength(11);
  expect(result.faqs.some(f => f.id === starter.id)).toBe(false);
});

it('removes FAQ content and approval when deleting even an unsaved starter', async () => {
  const q = { upsert: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: { id: 'faq-id' }, error: null }) };
  q.upsert.mockReturnValue(q); q.select.mockReturnValue(q);
  const db = { from: () => q } as unknown as SupabaseClient;
  await new KnowledgeEditor(db).deleteFaq('tenant-a', 'faq-id');
  expect(q.upsert).toHaveBeenCalledWith({ id: 'faq-id', tenant_id: 'tenant-a', question: '', answer: '', is_published: false, deleted_at: expect.any(String) }, { onConflict: 'id' });
  q.single.mockResolvedValue({ data: null, error: null } as never);
  await expect(new KnowledgeEditor(db).deleteFaq('tenant-a', 'faq-id')).rejects.toThrow('Could not delete');
});

it('scopes branch deletion and reports denied or failed deletes without false success', async () => {
  const q = { delete: vi.fn(), eq: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: { id: 'branch-id' }, error: null }) };
  q.delete.mockReturnValue(q); q.eq.mockReturnValue(q); q.select.mockReturnValue(q);
  const db = { from: () => q } as unknown as SupabaseClient;
  await new KnowledgeEditor(db).deleteBranch('tenant-a', 'branch-id');
  for (const pair of [['tenant_id', 'tenant-a'], ['category', 'branch'], ['id', 'branch-id']]) expect(q.eq).toHaveBeenCalledWith(...pair);
  expect(q.eq).not.toHaveBeenCalledWith('locale',expect.anything());
  q.single.mockResolvedValue({ data: null, error: null } as never);
  await expect(new KnowledgeEditor(db).deleteBranch('tenant-a', 'branch-id')).rejects.toThrow('Could not delete');
  q.single.mockRejectedValue(new Error('Network unavailable'));
  await expect(new KnowledgeEditor(db).deleteBranch('tenant-a', 'branch-id')).rejects.toThrow('Network unavailable');
});
