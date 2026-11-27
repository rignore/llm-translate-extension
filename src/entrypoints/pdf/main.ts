import { PdfViewer } from '@/pdf/viewer';
import './style.css';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const fileUrl = new URLSearchParams(location.search).get('file');
const viewer = new PdfViewer(
  $('pages'),
  {
    status: $('status'),
    title: $('title'),
    notice: $('notice'),
    showOriginal: $<HTMLInputElement>('show-original'),
    hidePdf: $<HTMLInputElement>('hide-pdf'),
    retry: $<HTMLButtonElement>('retry'),
  },
  fileUrl,
);

if (fileUrl) {
  const source = $<HTMLAnchorElement>('source');
  source.href = fileUrl;
  source.hidden = false;
  void viewer.openUrl(fileUrl);
} else {
  const notice = $('notice');
  notice.textContent = '번역할 PDF 파일을 고르거나 이 창에 끌어다 놓으세요.';
  notice.hidden = false;
}

async function openFile(file: File) {
  await viewer.openData(await file.arrayBuffer(), file.name);
}

$<HTMLInputElement>('file').addEventListener('change', (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) void openFile(file);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))) void openFile(file);
});
