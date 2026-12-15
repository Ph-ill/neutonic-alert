import { site } from '../core/shared.js';
import { escape } from './pages.js';

const font = "'Fredoka', 'Arial Rounded MT Bold', 'Nunito', Arial, sans-serif";
const table = 'role="presentation" border="0" cellspacing="0" cellpadding="0"';
const brand = 'Neutonic Japan Alert';
const cardBorder = 'border:1px solid #d69f7a;border-bottom:4px solid #b0704f';
const cardFill = 'background-color:#fff5e5;background-image:linear-gradient(#fff5e5,#fff5e5)';
const lift = 'inset 0 4px 6px #ffffffaa,inset 0 -7px 9px #813a2033,0 9px 18px #451b1533';

function layout(title: string, preview: string, content: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${escape(title)}</title>
<style>
@font-face{font-family:Fredoka;font-weight:700;src:url("${site}/assets/fredoka-latin-700-normal.woff2") format("woff2")}
/* Gmail leaves gradients intact when it recolours solid fills and text. */
u + .body .ink{background-image:linear-gradient(#391b10,#391b10);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}
u + .body .secondary .ink{background-image:linear-gradient(#75245d,#75245d)}
u + .body a.secondary{text-decoration-color:#75245d}
u + .body .gs{background:#000;mix-blend-mode:screen}
u + .body .gf{background:#000;mix-blend-mode:difference}
@media(max-width:480px){.panel{padding:20px 12px!important}.wordmark{width:250px!important}.card{padding:20px 10px!important}}
@media(prefers-color-scheme:dark){
  .shop{background:#31182b!important}
  .panel,.card{border-color:#783f57 #783f57 #210e1b!important}
  .wordmark{color:#ffbad5!important}
  .panel{background:#512b40!important;color:#ffe7c9!important}
  .card{background:#391e30!important;color:#fff1da!important}.secondary{color:#ffbad5!important}
}
</style></head>
<body class="body" style="margin:0;padding:0">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escape(preview)}</div>
<table ${table} width="100%" class="shop" bgcolor="#ffb6bd" style="background-color:#ffb6bd;background-image:linear-gradient(#ffb6bd,#ffb6bd)">
<tr><td align="center" style="padding:28px 10px 40px">
<!--[if mso]><table role="presentation" width="600"><tr><td><![endif]-->
<table ${table} width="100%" style="max-width:600px;table-layout:fixed;margin:auto">
<tr><td class="panel" align="center" bgcolor="#ffe7c9" style="padding:24px 32px 30px;background-image:linear-gradient(165deg,#fff1da,#f4d5b3);border:2px solid #b0704f;border-bottom:6px solid #965435;border-radius:38px;box-shadow:${lift};font-family:${font};color:#391b10;overflow-wrap:anywhere">
<img src="${site}/assets/email-logo.png" alt="${brand}" width="96" height="96" style="display:block;margin:auto;border:0;font:700 15px/20px ${font}">
<img class="wordmark" src="${site}/assets/email-wordmark.png" alt="NEUTONIC" width="340" height="75" style="display:block;margin:auto;border:0;max-width:100%;height:auto;font:700 32px/1.2 ${font};color:#a53160;text-align:center">
<div style="font:700 17px/24px ${font};letter-spacing:3px;margin:6px 0 22px"><span class="ink">JAPAN ALERT</span></div>
${content}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}

function https(url: string) {
  return /^https:\/\/[^\s]+$/i.test(url) && URL.canParse(url);
}

function ink(text: string) {
  return `<span class="ink">${escape(text)}</span>`;
}

function secondary(label: string, url: string) {
  return https(url)
    ? `<a class="secondary" style="color:#75245d;font-weight:700;text-decoration:underline" href="${escape(url)}">${ink(label)}</a>`
    : ink(label + ': ' + url);
}

// Blue Raspberry bevel, with a solid fill for clients that drop gradients.
function button(label: string, url: string) {
  if (!https(url)) return ink(label + ': ' + url);
  return `<table ${table} align="center" style="margin:0 auto"><tr>
<td align="center" bgcolor="#166c9c" style="padding:5px 12px;mso-padding-alt:15px 28px;border:1px solid #125781;border-bottom:5px solid #153e64;border-radius:40px;background-image:linear-gradient(#166c9c,#125781);box-shadow:inset 0 4px 5px #ffffff55,inset 0 -5px 7px #32194355,0 5px 12px #41171044">
<a href="${escape(url)}" style="display:block;padding:10px 16px;color:#fff9ed;font:700 21px/26px ${font};text-shadow:0 2px 2px #153e64;text-decoration:none"><span class="gs"><span class="gf">${escape(label)}</span></span></a>
</td></tr></table>`;
}

export interface Product {
  name: string;
  retailer: string;
  url: string;
  flavours: string;
  price: string;
  pack: string;
  report: string;
}

function card(product: Product) {
  const { name, retailer, url, flavours, price, pack, report } = product;
  return `<table ${table} width="100%" style="table-layout:fixed"><tr><td style="padding-bottom:20px">
<table ${table} width="100%" style="table-layout:fixed"><tr>
<td class="card" align="center" bgcolor="#fff5e5" style="padding:24px 18px;${cardFill};${cardBorder};border-top:7px solid #d96f83;border-radius:26px;box-shadow:${lift};font:700 17px/25px ${font}">
<div class="secondary" style="color:#75245d">${ink(retailer)}</div>
<h2 style="font:700 24px/30px ${font};margin:4px 0">${ink(name)}</h2>
<div>${ink(flavours)}</div>
<div style="margin:10px 0 18px"><span class="ink"><strong style="font-size:22px">${escape(price)}</strong> &nbsp;·&nbsp; ${escape(pack)}</span></div>
${button('View product', url)}
<div style="margin-top:20px;font-size:14px">${secondary('Report wrong alert', report)}</div>
</td></tr></table></td></tr></table>`;
}

export function subscriberHtml(action: string | Product[], unsubscribe: string, notice: string) {
  const confirmation = typeof action === 'string';
  const title = confirmation ? 'Confirm my alerts' : 'Neutonic Japan stock alert';
  const body = confirmation ? button(title, action)
    : `<h1 style="font:700 28px/34px ${font};margin:0 0 16px"><span class="ink">Stock alert</span></h1>${action.map(card).join('')}`;
  const preview = confirmation ? title : action.map(p => p.retailer + ' · ' + p.price).join(' / ').slice(0, 110);
  return layout(title, preview, `${body}
<div style="margin-top:${confirmation ? 30 : 6}px;font:14px/21px Arial,sans-serif">
${secondary('Unsubscribe', unsubscribe)}<br>${ink(notice).replaceAll('\n', '<br>')}
</div>`);
}

export function adminHtml(subject: string, text: string) {
  return layout(subject, subject, `<h1 style="margin:0 0 16px;font:700 26px/32px ${font}">${ink(subject)}</h1>
<div class="card" style="padding:20px;text-align:left;${cardBorder};border-radius:20px;${cardFill};white-space:pre-wrap;word-break:break-word;font:16px/24px ${subject === 'Daily review' ? 'Consolas,monospace' : font}">${ink(text)}</div>`);
}
