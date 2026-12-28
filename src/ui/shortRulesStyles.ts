/** short-rules.css for the games that live in a frame: the host page styles do not reach them. Keep both equal. */
export const shortRulesStyles = String.raw`
.short-rules{margin:12px 0 16px;padding:0 4px;list-style:none;text-align:left}
.short-rules>li{position:relative;margin:0 0 10px;padding-left:20px;font-size:15px;line-height:1.45;color:inherit}
.short-rules>li::before{content:'';position:absolute;left:3px;top:.55em;width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.6}
.short-rules-more{margin:14px 0;text-align:left}
.short-rules-more>summary{display:flex;align-items:center;min-height:44px;font-size:15px;font-weight:700;cursor:pointer}
.short-rules-more>summary::before{content:'';width:7px;height:7px;margin:0 12px 0 3px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(-45deg)}
.short-rules-more[open]>summary::before{transform:rotate(45deg)}
.short-rules-more>summary::-webkit-details-marker{display:none}
/* Repeated class: older dialog styles shrink every paragraph on phones. */
.short-rules-more.short-rules-more.short-rules-more p{margin:0 0 8px;font-size:14px;line-height:1.5;color:inherit}
`;
