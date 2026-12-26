export function downloadText(name: string, contents: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], {type}));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
