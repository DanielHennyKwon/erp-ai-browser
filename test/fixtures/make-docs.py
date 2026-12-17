# 일반 업무 모듈 시험 파일 만들기(형식마다 3개). 모든 이름·숫자는 지어낸 것.
# 실행: python3 test/fixtures/make-docs.py  (openpyxl, python-docx, reportlab, LibreOffice 필요)
import os, subprocess, sys, tempfile, datetime
from openpyxl import Workbook
from docx import Document
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'docs')
os.makedirs(OUT, exist_ok=True)
P = lambda n: os.path.join(OUT, n)

# ---------- 엑셀 ----------
wb = Workbook(); ws = wb.active; ws.title = '매출'
ws.append(['월', '거래처', '공급가액', '부가세', '합계'])
rows = [('1월', '가나상사', 1200000), ('2월', '다라무역', 3400000), ('3월', '가나상사', 980000), ('4월', '마바산업', 2150000)]
for m, c, a in rows: ws.append([m, c, a, a // 10, a + a // 10])
wb.save(P('xlsx-1-매출.xlsx'))

wb = Workbook(); ws = wb.active; ws.title = '거래처'
ws.append(['거래처', '사업자번호', '담당자', '전화'])
ws.append(['가나상사', '123-45-67890', '홍길동', '02-123-4567'])
ws.append(['다라무역', '234-56-78901', '김철수', '051-234-5678'])
ws2 = wb.create_sheet('잔액')
ws2.append(['거래처', '기초', '증가', '감소', '기말'])
ws2.append(['가나상사', 500000, 1200000, 900000, None]); ws2['E2'] = '=B2+C2-D2'
ws2.append(['다라무역', 0, 3400000, 3400000, None]); ws2['E3'] = '=B3+C3-D3'
ws3 = wb.create_sheet('메모'); ws3['A1'] = '분기 마감 전 잔액 확인'
wb.save(P('xlsx-2-여러시트.xlsx'))
# 수식 값이 저장되도록 LibreOffice로 다시 저장
with tempfile.TemporaryDirectory() as d:
    subprocess.run(['soffice', '--headless', '--convert-to', 'xlsx', '--outdir', d, P('xlsx-2-여러시트.xlsx')], check=True, capture_output=True)
    os.replace(os.path.join(d, 'xlsx-2-여러시트.xlsx'), P('xlsx-2-여러시트.xlsx'))

wb = Workbook(); ws = wb.active; ws.title = '지출'
ws['A1'] = '2026년 12월 경비 정리'; ws.merge_cells('A1:D1')
ws.append([])
ws.append(['날짜', '항목', '금액', '비고'])
for i, (it, amt) in enumerate([('사무용품', 45000), ('교통비', 12800), ('식대', 96000), ('통신비', 55000), ('도서', 23000)]):
    ws.append([datetime.date(2026, 12, 1 + i * 3), it, amt, '법인카드' if i % 2 == 0 else '현금'])
    ws.cell(row=ws.max_row, column=1).number_format = 'yyyy-mm-dd'
wb.save(P('xlsx-3-경비_제목줄.xlsx'))

# ---------- 워드 ----------
doc = Document()
doc.add_heading('회의록: 연말 결산 준비', level=1)
doc.add_paragraph('일시: 2026년 12월 10일 오후 2시. 참석: 대표, 회계 담당, 영업 담당.')
doc.add_heading('결정 사항', level=2)
doc.add_paragraph('재고 실사는 12월 28일에 한다.', style='List Bullet')
doc.add_paragraph('미수금 3건은 12월 20일까지 거래처에 조회서를 보낸다.', style='List Bullet')
doc.add_heading('할 일', level=2)
doc.add_paragraph('회계 담당은 법인카드 사용 내역을 12월 15일까지 정리한다.')
doc.save(P('docx-1-회의록.docx'))

doc = Document()
doc.add_heading('견적서', level=1)
doc.add_paragraph('수신: 다라무역 귀하')
t = doc.add_table(rows=1, cols=4); t.style = 'Table Grid'
for i, h in enumerate(['품목', '수량', '단가', '금액']): t.rows[0].cells[i].text = h
for name, q, u in [('A4 용지', 10, 25000), ('토너', 2, 89000), ('파일철', 30, 1500)]:
    r = t.add_row().cells; r[0].text = name; r[1].text = str(q); r[2].text = f'{u:,}'; r[3].text = f'{q*u:,}'
doc.add_paragraph('합계 금액: 473,000원 (부가세 별도)')
doc.save(P('docx-2-견적서_표.docx'))

doc = Document()
doc.add_heading('업무 안내', level=1)
for i in range(1, 9):
    doc.add_heading(f'{i}. 절차 {i}', level=2)
    doc.add_paragraph(f'{i}단계에서는 서류를 확인하고 담당자에게 넘깁니다. 기한은 매월 {i + 5}일입니다. ' * 3)
t = doc.add_table(rows=1, cols=2); t.style = 'Table Grid'
t.rows[0].cells[0].text = '서류'; t.rows[0].cells[1].text = '제출처'
for a, b in [('통장 사본', '회계팀'), ('세금계산서', '회계팀'), ('계약서', '대표')]:
    r = t.add_row().cells; r[0].text = a; r[1].text = b
doc.save(P('docx-3-긴안내.docx'))

# ---------- PDF ----------
pdfmetrics.registerFont(TTFont('Wqy', '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', subfontIndex=0))
c = canvas.Canvas(P('pdf-1-안내문.pdf'), pagesize=A4)
c.setFont('Wqy', 16); c.drawString(60, 780, '부가가치세 신고 안내')
c.setFont('Wqy', 11)
y = 750
for line in ['신고 기간: 2027년 1월 1일부터 1월 25일까지', '대상: 2026년 2기 확정 신고 대상 사업자', '준비 서류: 매출·매입 세금계산서, 카드 사용 내역', '문의: 회계 담당 02-000-0000']:
    c.drawString(60, y, line); y -= 22
c.showPage(); c.save()

c = canvas.Canvas(P('pdf-2-영문2쪽.pdf'), pagesize=A4)
for page in (1, 2):
    c.setFont('Helvetica-Bold', 14); c.drawString(60, 780, f'Quarterly Report - Page {page}')
    c.setFont('Helvetica', 11)
    for i in range(10): c.drawString(60, 750 - i * 18, f'Item {page}-{i}: revenue {1000 * (i + 1):,} USD, cost {600 * (i + 1):,} USD')
    c.showPage()
c.save()

with tempfile.TemporaryDirectory() as d:
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', d, P('docx-2-견적서_표.docx')], check=True, capture_output=True)
    os.replace(os.path.join(d, 'docx-2-견적서_표.pdf'), P('pdf-3-견적서_표.pdf'))

# ---------- 글 ----------
open(P('txt-1-메모.txt'), 'w', encoding='utf-8').write('오늘 할 일\n- 은행 잔액 확인\n- 거래처 미수금 3건 연락\n- 12월 25일까지 원천세 자료 정리\n\n참고: 가나상사 미수 1,200,000원\n')
open(P('txt-2-거래내역.csv'), 'w', encoding='utf-8-sig').write('날짜,적요,입금,출금,잔액\n2026-12-01,기초,,,"5,000,000"\n2026-12-03,가나상사 입금,"1,200,000",,"6,200,000"\n2026-12-05,사무실 임대료,,"1,500,000","4,700,000"\n2026-12-09,다라무역 입금,"3,400,000",,"8,100,000"\n')
open(P('txt-3-옛한글.txt'), 'w', encoding='cp949').write('[공지] 연말정산 자료 제출\n\n제출 기한: 2027년 1월 20일\n제출 서류: 간소화 PDF, 부양가족 서류\n\n이름\t부서\t제출\n홍길동\t회계\t완료\n김철수\t영업\t미제출\n')
print('ok', sorted(os.listdir(OUT)))
