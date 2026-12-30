// The shell every page is loaded into. Only this extension's own files can run or load.

import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

export interface Page { /** The id of the element the page draws into. */ id: string; title: string; scripts: string[]; styles: string[] }

export function openPage(
  extension: vscode.Uri, viewType: string, page: Page, column: vscode.ViewColumn | { viewColumn: vscode.ViewColumn; preserveFocus?: boolean } | vscode.WebviewPanel,
): vscode.WebviewPanel {
  const media = vscode.Uri.joinPath(extension, 'media');
  const options = { enableScripts: true, localResourceRoots: [media] };
  // A panel that VS Code brought back after a reload is filled in again.
  const panel = typeof column === 'object' && 'webview' in column ? column : vscode.window.createWebviewPanel(viewType, page.title, column, options);
  panel.webview.options = options;
  panel.iconPath = vscode.Uri.joinPath(extension, 'images', 'icon.png');
  const { webview } = panel, nonce = randomBytes(16).toString('base64');
  const file = (name: string): vscode.Uri => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
  webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${page.title.replace(/[&<>"]/g, '')}</title>
${page.styles.map(name => `<link rel="stylesheet" href="${file(name)}">`).join('\n')}
</head>
<body>
<div id="${page.id}"></div>
${page.scripts.map(name => `<script nonce="${nonce}" src="${file(name)}"></script>`).join('\n')}
</body>
</html>`;
  return panel;
}
