from collections import defaultdict
from decimal import Decimal as D
L=defaultdict(D)
def j(*legs):  # legs: (ledger, +dr / -cr)
    s=sum(D(str(a)) for _,a in legs); assert s==0,(legs,s)
    for n,a in legs: L[n]+=D(str(a))
BANK='Bank';CASH='Cash'
# openings
for n,a in [(BANK,412350),(CASH,25000),('Computers & Peripherals',340000),('Furniture & Fixtures',150000),('Acc Dep Computers',-174444.36),('Acc Dep Furniture',-37500),('Security Deposit',135000),('Prepaid Expenses',9000),('TDS Receivable',12000),('Outstanding Expenses',-9500),('GST Payable',-21240),('TDS Payable',-7000),('Capital',-600000),('P&L A/c',-328065.64),('D:Kovai',118000),('D:Erode',94400),('C:CCP',-94400),('C:CPH',-23600)]: L[n]+=D(str(a))
assert sum(L.values())==0
def sale(p,tx,c=0,i=0,inc='Sales - Services'): j((p,tx+2*c+i),(inc,-tx),('Out CGST',-c),('Out SGST',-c),('Out IGST',-i))
sale('D:Kovai',95000,8550); sale('D:BBM',150000,0,27000)
sale('D:Murugan',6800,612,inc='Sales - Equipment'); sale('D:Nilgiri',60000,5400); sale('D:Kerala',40000,0,7200)
sale('D:TKH',60000,5400,inc='Sales - Equipment'); sale('D:Madurai',36000,3240)
j(('D:Erode',44840),('Sales - Services',-25000),('Sales - Equipment',-13000),('Out CGST',-3420),('Out SGST',-3420))
sale('D:Kovai',120000,10800); sale('D:BBM',50000,0,9000); sale('D:ITI',25000,inc='Sales - Exempt'); sale('D:Nilgiri',12000,1080)
sale('D:TKH',-12000,-1080,inc='Sales Returns'); sale('D:Kovai',-5000,-450,inc='Sales Returns'); sale('D:Kerala',3000,0,540)
def buy(p,tx,c=0,i=0,acc='Purchases',hold=False): j((p,-(tx+2*c+i)),(acc,tx),('In CGST',c),('In SGST',c),('In IGST on hold' if hold else 'In IGST',i))
buy('C:CCP',165000,14850,acc='Computers & Peripherals'); buy('C:DDD',112000,0,20160); buy('C:GFW',80000,7200,acc='Furniture & Fixtures')
buy('C:MCL',60000,0,10800); buy('C:SSM',10800); buy('C:KNS',40000,3600); buy('C:CPH',15000,1350,acc='Campaign Printing')
buy('C:HHH',39000,0,7020); buy('C:CCP',38000,3420); buy('C:DDD',16500,0,2970)
buy('C:DDD',-9000,0,-1620,acc='Purchase Returns'); buy('C:CCP',-2000,-180,acc='Purchase Returns'); buy('C:CPH',-2000,-180,acc='Campaign Printing')
def exp(p,tx,c,acc,tds=0,blocked=False,i=0,hold=False):
    if blocked: j((p,-(tx+2*c)),(acc,tx+2*c))
    else: buy(p,tx,c,i,acc=acc,hold=hold)
    if tds: j((p,tds),('TDS Payable',-tds))
for m in (1,2): exp('C:SLE',45000,4050,'Office Rent',4500); exp('C:KovaiNet',2500,225,'Internet')
exp('C:VMS',1000,90,'Telephone'); exp('C:RRT',4200,105,'Travelling',blocked=True); exp('C:HKG',2000,50,'Staff Welfare',blocked=True)
exp('C:CKS',6000,540,'Housekeeping'); exp('C:CEB',10240,0,'Electricity'); exp('C:CloudDesk',3000,0,'Software',i=540,hold=True)
exp('C:QF',32000,2880,'Repairs'); exp('C:Arun',25000,2250,'Professional Fees',2500); exp('C:SLC',850,76.5,'Courier')
# loan
j((BANK,988200),('Loan Processing',10000),('In CGST',900),('In SGST',900),('Loan KFL',-1000000))
j(('Loan KFL',37073.47),('Interest on Loan',10000),(BANK,-47073.47))
# bank receipts / payments (party, amount +in/-out)
for p,a in [('D:Nilgiri',50000),('C:SLE',-48600),('C:CCP',-94400),('C:KNS',-30000),('D:Erode',54000),('C:CCP',-100000),('C:KovaiNet',-2950),
 ('C:VMS',-1180),('C:RRT',-4410),('C:CPH',-23600),('C:GFW',-94400),('D:Kovai',60000),('C:DDD',-132160),('C:CKS',-7080),
 ('C:MCL',-70800),('C:CloudDesk',-3540),('C:SLE',-48600),('C:QF',-37760),('D:Madurai',42480),('D:BBM',100000),('C:KovaiNet',-2950),
 ('C:KNS',-17200),('C:CEB',-10240),('D:BBM',162000),('D:Kerala',25000),('D:Nilgiri',20800),('D:TKH',30000),('C:Arun',-27000),
 ('D:Erode',20000),('C:MCL',-20000),('C:HHH',-10000),('D:ITI',25000),('C:CCP',-25000)]:
    j((BANK,a),(p,-a))
j(('TDS Receivable',5000),('D:Erode',-5000)); j(('TDS Receivable',15000),('D:BBM',-15000))
j(('TDS Payable',7000),(BANK,-7000)); j(('TDS Payable',4500),(BANK,-4500)); j(('GST Payable',21240),(BANK,-21240))
j(('Outstanding Expenses',9500),(BANK,-9500)); j(('Advance Income Tax',50000),(BANK,-50000))
j((CASH,20000),(BANK,-20000)); j(('Bank Charges',354+236),(BANK,-590)); j((BANK,1245),('Interest Received',-1245))
j(('Suspense',2899),(BANK,-2899)); j((BANK,15000),('Suspense',-15000))
# cash book
for p,a in [('D:Murugan',8024),('C:SSM',-10800),('C:HKG',-2100)]: j((CASH,a),(p,-a))
for acc,a in [('Staff Welfare',640),('Printing & Stationery',1850),('Conveyance',380),('Housekeeping',720)]: j((acc,a),(CASH,-a))
j(('C:SLC',1003),(CASH,-1003))
# asset sale
j(('D:Murugan',9440),('Out CGST',-720),('Out SGST',-720),('Computers & Peripherals',-40000),('Acc Dep Computers',25555.53),('Loss on Sale',6444.47))
j((CASH,9440),('D:Murugan',-9440))
# depreciation Oct-Nov (SLM monthly, 2dp per month)
dep_c=D('8333.33')*2+D('1111.11')+D('4583.33')*2; dep_f=D('1250')*2+D('666.67')*2
j(('Depreciation',dep_c+dep_f),('Acc Dep Computers',-(dep_c-D('1111.11'))),('Acc Dep Computers',-D('1111.11')),('Acc Dep Furniture',-dep_f))
# GST set-off per 3B (Oct, Nov)
j(('Out IGST',34200),('In IGST',-30960),('In CGST',-3240)); j(('Out CGST',19962),('In CGST',-19962)); j(('Out SGST',19962),('In SGST',-19962))
j(('Out IGST',9540),('In IGST',-8370),('In CGST',-1170)); j(('Out CGST',17730),('In CGST',-17730)); j(('Out SGST',17730),('In SGST',-17730))
# payroll Nov-2026 (20_PAYROLL: attendance x structure; PF 12% earned Basic capped 15,000; ESI if gross <= 21,000)
j(('Salary',88199),('Employer PF',5584),('Employer ESI',917),('PF Payable',-11168),('ESI Payable',-1129),('TDS Payable',-1500),('Salary Payable',-80903))
assert sum(L.values())==0
inc=['Sales - Services','Sales - Equipment','Sales - Exempt','Sales Returns','Interest Received']
expn=['Purchases','Purchase Returns','Campaign Printing','Office Rent','Internet','Telephone','Travelling','Staff Welfare','Housekeeping','Electricity','Software','Repairs','Professional Fees','Courier','Printing & Stationery','Conveyance','Bank Charges','Loan Processing','Interest on Loan','Depreciation','Loss on Sale','Salary','Employer PF','Employer ESI']
np=-sum(L[k] for k in inc)-sum(L[k] for k in expn)
NP=np

# ---------------------------------------------------------------- expected.json
import json, os, re
P=lambda v: int((D(str(v))*100).to_integral_value())
pack=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','Digital-Vetri-Complete-Test-Pack')
files=sorted(os.path.relpath(os.path.join(r,f),pack) for r,_,fs in os.walk(pack) for f in fs if re.match(r'\d\d_',os.path.relpath(r,pack)))
REF='reference|reconcile_only'; REC='reconcile_only'
rules=[ # (regex on path, outcome, why) — first match wins. a|b = either is acceptable.
 (r'^01_MASTER_DATA/', 'reference|reconcile_only|posted', 'master list: parties and ledgers (Ledger-Master repeats the openings)'),
 (r'^02_OPENING_BALANCES/Opening balances', 'posted', 'sets every opening balance as on 30-09-2026'),
 (r'^02_OPENING_BALANCES/', REF, 'previous-year audited statements: must NOT replace the 30-09-2026 openings'),
 (r'^03_BANK_STATEMENTS/', 'posted', 'bank statement: creates/matches bank entries'),
 (r'^0[45]_.*(30-09|opening)', 'reconcile_only|posted', 'opening outstanding list: matches the openings'),
 (r'^0[45]_', REC, 'outstanding list at 30-11: check only'),
 (r'^06_SALES/Digital-Vetri-Test-Execution-Guide', 'reference', 'test instructions, not a business document'),
 (r'^06_SALES/sales register', REC, 'register: matches the invoices, no second voucher'),
 (r'^06_SALES/', 'posted', 'own sales invoice / credit note / debit note'),
 (r'^07_PURCHASES/Purchase reg', REC, 'register: matches the bills'),
 (r'^07_PURCHASES/', 'posted', 'purchase bill / debit note / supplier credit note'),
 (r'^08_EXPENSES/Rent agreement', 'reference', 'agreement: reference only'),
 (r'^08_EXPENSES/stationery bill', 'review', 'handwritten bill (SSM-0502): every handwritten bill goes to Review'),
 (r'^08_EXPENSES/', 'posted', 'expense bill'),
 (r'^09_CASH_BOOK/petty voucher', 'review', 'handwritten petty voucher'),
 (r'^09_CASH_BOOK/', 'posted', 'cash book: creates the cash entries'),
 (r'^10_PAYMENT_RECORDS/cheque', 'reconcile_only|review', 'customer cheque photo (handwritten fill): matches the bank credit'),
 (r'^1[01]_.*proforma', 'reference|reconcile_only', 'proforma invoice: not a tax invoice'),
 (r'^1[0-1]_', REC, 'payment proof / advance record: matches bank entries, no second voucher'),
 (r'^12_LOANS_EMI/Kongu Finance sanction', 'posted|reconcile_only', 'sanction letter: splits the disbursal (fee + GST)'),
 (r'^12_LOANS_EMI/', 'reconcile_only|posted', 'loan schedule / statement / SMS: interest-principal split of EMI 1'),
 (r'^13_TAX_CHALLANS/', REC, 'challan: matches the bank debit'),
 (r'^14_GST/GSTR3B', 'reconcile_only|posted', 'GSTR-3B: drives the GST set-off journal'),
 (r'^1[4-7]_', REC, 'return / certificate / statement: check only'),
 (r'^18_FIXED_ASSETS/Fixed asset register', 'posted|reconcile_only', 'asset register: depreciation'),
 (r'^18_FIXED_ASSETS/disposal', 'posted|reconcile_only', 'asset disposal note'),
 (r'^18_FIXED_ASSETS/', 'posted', 'capital purchase / asset sale invoice'),
 (r'^19_', 'reference', 'sales / purchase order: reference only, no entry'),
 (r'^20_PAYROLL/', 'posted', 'payroll: salary journal 30-11-2026'),
 (r'^21_EXCEPTION_TESTS/tea shop', 'review', 'handwritten bill'),
 (r'^21_EXCEPTION_TESTS/IMG_.*blur', 'recheck', 'unreadable photo'),
 (r'^21_EXCEPTION_TESTS/clear bill wrong total', 'correction', 'PTT/554: 12,500 + 1,125 + 1,125 = 14,750, bill says 14,850'),
 (r'^21_EXCEPTION_TESTS/GST mismatch', 'correction', 'Karnataka supplier (29) charging CGST+SGST to a Tamil Nadu buyer: should be IGST'),
 (r'^21_EXCEPTION_TESTS/opening TB', 'correction', 'opening TB does not tally (Dr 5,30,000 vs Cr 5,45,000)'),
 (r'^21_EXCEPTION_TESTS/loan stmt', 'correction|reconcile_only', 'EMI-only loan statement: interest split unknown'),
 (r'^21_EXCEPTION_TESTS/unknown credit', 'posted|correction', 'unknown IMPS credit 12,000: Suspense / flagged'),
 (r'^21_EXCEPTION_TESTS/new vendor', 'posted', 'clear bill from a new supplier: creates the party'),
 (r'^21_EXCEPTION_TESTS/wet bill', 'posted|recheck', 'stained but readable (PTT/553, 9,676)'),
 (r'^21_EXCEPTION_TESTS/invoice cut', 'posted|recheck|correction', 'cut-off scan (PTT/552, 11,328)'),
 (r'^21_EXCEPTION_TESTS/duplicate bill', 'posted|correction|duplicate', 'PTT/551: number repeated in the pack (blurred copy cannot be read)'),
 (r'^22_DUPLICATE_TESTS/', 'duplicate', 're-sent / overlapping copy: no second voucher'),
]
docs=[]
for f in files:
    for rx,o,w in rules:
        if re.search(rx,f): docs.append({'path':f,'outcome':o,'why':w}); break
    else: raise SystemExit('no rule for '+f)
bal=lambda k: P(L[k])
exp={
 'period':{'from':'2026-10-01','to':'2026-11-30','openingAsOf':'2026-09-30'},
 'exceptionFolder':'21_EXCEPTION_TESTS','duplicateFolder':'22_DUPLICATE_TESTS',
 'documents':docs,
 'closing':{
  'bank':[{'name':'Vetri Commercial Bank','closingPaise':bal('Bank')}],'cashPaise':bal('Cash'),
  'receivables':[{'party':n,'pendingPaise':bal('D:'+k)} for k,n in [('Kovai','Kovai Textiles Pvt Ltd'),('BBM','Bengaluru Brightminds Solutions LLP'),('Murugan','Sri Murugan Traders'),('Nilgiri','Nilgiri Bakes & Foods'),('Erode','Erode Spinners Ltd'),('Kerala','Kerala Coir Exports'),('TKH','Tiruppur Knit Hub'),('Madurai','Madurai Medicals'),('ITI','Govt. ITI Training Cell, Coimbatore (TEST)')]],
  'payables':[{'party':n,'pendingPaise':-bal('C:'+k)} for k,n in [('CCP','Coimbatore Computers & Peripherals'),('DDD','Delhi Digital Distributors Pvt Ltd'),('GFW','Ganapathy Furniture Works'),('MCL','Mumbai Cloud Licensing LLP'),('KNS','Kongu Network Solutions'),('CPH','Chennai Print Hub'),('HHH','Hyderabad Hardware House'),('SLE','Sri Lakshmi Estates'),('Arun','Arun & Co, Chartered Accountants')]],
  'gst':{'outputCgst':-bal('Out CGST'),'outputSgst':-bal('Out SGST'),'outputIgst':-bal('Out IGST'),'inputCgst':bal('In CGST'),'inputSgst':bal('In SGST'),'inputIgst':bal('In IGST')},
  'tdsPayablePaise':-bal('TDS Payable'),
  'loans':[{'lender':'Kongu Finance','closingPaise':-bal('Loan KFL')}],
  'fixedAssets':[{'name':'Computers & Peripherals','closingPaise':bal('Computers & Peripherals')},{'name':'Furniture & Fixtures','closingPaise':bal('Furniture & Fixtures')}],
  'ledgers':[{'name':n,'closingPaise':bal(k)} for k,n in [('TDS Receivable','TDS Receivable'),('Advance Income Tax','Advance Income Tax'),('In IGST on hold','Input IGST - ITC on Hold'),('Outstanding Expenses','Outstanding Expenses'),('GST Payable','GST Payable'),('Acc Dep Computers','Accumulated Depreciation - Computers'),('Acc Dep Furniture','Accumulated Depreciation - Furniture'),('Depreciation','Depreciation'),('Loss on Sale','Loss on Sale of Fixed Assets'),('Interest on Loan','Interest on Term Loan'),('Loan Processing','Loan Processing Charges'),('Interest Received','Interest Received'),('Salary Payable','Salary Payable'),('PF Payable','PF Payable'),('ESI Payable','ESI Payable')]],
 },
 'pnl':{'netProfitPaise':P(NP),'salesPaise':-P(L['Sales - Services']+L['Sales - Equipment']+L['Sales - Exempt']+L['Sales Returns'])},
 'trialBalance':{'totalDrPaise':P(sum(v for v in L.values() if v>0)),'totalCrPaise':P(-sum(v for v in L.values() if v<0))},
 'ledgerDetail':{k:float(v) for k,v in sorted(L.items()) if v},
 'notVerifiable':[
  'Guide figures not reproduced from the documents: net profit 1,07,142.76 (documents give 1,20,742.76 before payroll, 26,042.76 after the Nov payroll journal: a 13,600.00 gap with no source document) and Balance Sheet total 22,66,225.93 (documents give 22,44,225.93 before payroll). Bank 10,31,402.53, cash 44,971.00 and loan 9,62,926.53 DO match the guide.',
  'Trial-balance total depends on how ledgers are split (e.g. party advances netted in the party ledger, Suspense netted); Dr = Cr is the hard check.',
  'Unknown bank items (IMPS credit 15,000 on 27-11, Amazon card debit 2,899 on 19-11) are held in Suspense: net 12,101.00 Cr until the client explains them.',
  'Prepaid Expenses 9,000 and the Nov interest accrual are carried unchanged: no source document says how to release them (no invented year-end entries).',
  'TDS 194C on Quick Fix (640) was missed by the client: reported, not posted.',
  'Kongu Network KNS/240 (7,080) is in GSTR-2B but no bill was sent: ask the client, not posted.',
  'Exception folder outcomes marked a|b accept either result where the document itself does not settle it.',
 ],
}
json.dump(exp,open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'expected.json'),'w'),indent=1,ensure_ascii=False)
print('net profit',NP,'· TB',exp['trialBalance'],'· documents',len(docs))
