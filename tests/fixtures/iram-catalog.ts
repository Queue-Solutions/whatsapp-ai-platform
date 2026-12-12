import type {KnowledgeSource} from '../../src/modules/ai/contracts';
/**
 * A copy of the IRAM catalog shape as configured in the dashboard (December
 * 2026), with fictional phone numbers. Used to replay real conversations.
 */
const general='Saturday to Thursday: 11:00 AM to 10:00 PM | Friday: 2:00 PM to 10:00 PM';
const btcHours='Daily from 12:00 PM to 8:30 PM, except Friday from 2:00 PM to 8:30 PM.';
const repairHours='Daily from 1:00 PM to 9:00 PM, except Sunday (weekly day off), and Friday from 2:00 PM to 9:00 PM.';
type Row=[name:string,nameAr:string,city:string,cityAr:string,address:string,lat:string,lon:string,btc:boolean,repair:boolean,hours?:string];
const rows:Row[]=[
  ['IRAM Korba','ارم كوربة','Heliopolis','مصر الجديدة','10 Nazih Khalifa St., Korba, Heliopolis','30.0893161','31.3279017',true,true],
  ['IRAM ZIA','ارم زيا','New Cairo','القاهرة الجديدة','South 90th Street (ZIA Mall), Next to El Halab Restaurant','30.008213','31.526344',false,true],
  ['IRAM Nox','ارم نوكس','New Cairo','القاهرة الجديدة','Nox Mall, First Floor, Fifth Settlement','30.028306','31.47887',true,true],
  ['IRAM Arkan','ارم أركان','6th of October City','مدينة 6 أكتوبر','Arkan Plaza Mall, next to Crowne Plaza Hotel, 6th of October City','30.0212778','31.0048333',true,true],
  ['TJH Mivida','TJH ميفيدا','New Cairo','القاهرة الجديدة','Mivida Compound, Next to Tortina store, New Cairo','30.0075556','31.5343889',true,false],
  ['TJH City stars','TJH سيتي ستارز','Nasr City','مدينة نصر','City Stars Mall, Third Floor, next to Espresso Lab','30.074494','31.346992',true,false],
  ['TJH Maadi','TJH المعادي','Maadi','المعادي','216 Degla Street, Building 2/3','29.9653889','31.2768611',true,false],
  ['IRAM Alex','ارم الإسكندرية','Alexandria','الإسكندرية','10 Syria Street, IRAM Jewelry Villa','31.229037','29.951501',true,true],
  ['IRAM Mansoura','ارم المنصورة','Mansoura','المنصورة','El Mashaya El Sofleya Street, El Gezira Plaza Mall','31.04617','31.368529',true,false],
  ['TJH El Kawthar','TJH الكوثر','Hurghada ','الغردقة','531 El Bnook Street, Mubarak 2, El Kawthar Area','27.195925','33.830883',false,true,btcHours],
  ['TJH Senzo Mall','TJH سنزو مول','Hurghada','الغردقة','Senzo Mall, Shop No. 5A','27.0955375','33.8219067',false,false,btcHours],
  ['TJH Kempinski Hotel ','TJH فندق كمبنسكي','Hurghada','الغردقة','Kempinski Hotel, Soma Bay','26.849863','33.988266',false,false,btcHours],
];
export const iramBranches:KnowledgeSource[]=rows.map(([name,nameAr,city,cityAr,address,latitude,longitude,btc,repair,hours],index)=>({
  id:`iram-branch-${index}`,kind:'fact',label:name,updatedAt:'2026-12-12',branchOrder:index,
  content:JSON.stringify({category:'branch',value:{name,nameAr,city,cityAr,address,hours:hours??general,phone:'',exceptions:'',latitude,longitude,
    mapsUrl:`https://maps.google.com/?q=${latitude},${longitude}`,btcEnabled:btc,btcHours:btc?btcHours:'',btcPhone:btc?`0120000${String(index).padStart(4,'0')}`:'',
    maintenanceEnabled:repair,...(repair?{maintenanceHours:repairHours}:{})}}),
}));
const faq=(id:string,question:string,answer:string):KnowledgeSource=>({id,kind:'faq',label:id,updatedAt:'2026-12-12',content:JSON.stringify({question,answer})});
export const iramFaqs:KnowledgeSource[]=[
  faq('faq-booking','How can customers book, change or cancel an appointment?','Through WhatsApp or phone'),
  faq('faq-offer','What does your business do, and which products or services do you offer?','We offer jewelry and BTC products (gold bars and gold coins), we have maintenance, technical care and repair services.'),
  faq('faq-photos','Could you provide more product photos or additional design options for this product?','You can visit our website or social media platforms:\n\nWebsite: \nhttps://iramjewelry.com'),
  faq('faq-returns','What is your exchange and returns policy?','Our policy allows returns or exchanges of our products only in accordance with the specified terms and conditions.\nYou are welcome to visit any of our official branches to complete the return or exchange during working hours:\n•\tSaturday to Thursday: 11:00 AM – 10:00 PM \n•\tFriday: 2:00 PM – 10:00 PM'),
  faq('faq-offers','What promotional offers or discounts are currently available?','There are currently no promotional offers available.'),
  faq('faq-jobs','Do you have any job vacancies?','Please send your CV to the Human Resources email address.'),
  faq('faq-shipping','Do you offer shipping or delivery?','Yes. Shipping is available when you order through our website: https://iramjewelry.com'),
];
export const iramCatalog=[...iramFaqs,...iramBranches];
