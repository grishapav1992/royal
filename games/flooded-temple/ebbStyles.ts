/** «Ebb» layout: the scene fills the iframe the host gives the game beside its chat. */
export const ebbStyles=String.raw`
.ebb{--gold:#efc47b;--pale:#fbe7bd;--serif:Georgia,'Times New Roman',serif;position:relative;height:100svh;min-height:0;overflow:hidden;background:#06161c;color:var(--pale);font-family:Arial,Helvetica,sans-serif;isolation:isolate;user-select:none;-webkit-user-select:none}
.ebb *{box-sizing:border-box}.ebb button,.ebb input,.ebb select{font:inherit;color:inherit}.ebb button{cursor:pointer;touch-action:manipulation}.ebb button:disabled{cursor:default;opacity:.45}
.ebb :focus-visible{outline:2px solid #fff1c4;outline-offset:2px}
.ebb>canvas{position:absolute;pointer-events:none}.ebb-bg,.ebb-back,.ebb-hero,.ebb-fx{inset:0;width:100%;height:100%}
.ebb.shake .ebb-bg{animation:ebb-shake .5s linear}@keyframes ebb-shake{0%,100%{transform:none}20%{transform:translate(4px,-3px)}40%{transform:translate(-5px,2px)}60%{transform:translate(3px,3px)}80%{transform:translate(-2px,-2px)}}
.ebb-top{position:absolute;inset:0 0 auto;height:var(--top,52px);display:flex;align-items:center;gap:14px;padding:0 14px;background:linear-gradient(#041016d9,#04101600);container:ebbtop/inline-size}
.ebb-top h1{margin:0;font:700 clamp(17px,2.1vw,26px)/1 var(--serif);letter-spacing:.04em;color:var(--gold);text-shadow:0 2px 6px #000,0 0 18px #000a;white-space:nowrap}.ebb-top h1{min-width:0;overflow:hidden;text-overflow:ellipsis;padding-block:4px}.ebb-top nav{flex:none}
.ebb-free{white-space:nowrap;font:700 15px/1 var(--serif);color:#1d2a1c;background:linear-gradient(#fff0bd,#dca748);padding:8px 14px;border-radius:99px;border:1px solid #fff6d8;box-shadow:0 0 18px #ffcf7a80}.ebb-free[hidden]{display:none}
.ebb-top nav{margin-left:auto;display:flex;gap:8px}.ebb-top nav button{width:42px;height:42px;border-radius:50%;background:#0c272ddd;border:1px solid #b98b45;display:grid;place-items:center;padding:0}.ebb-top nav button:hover{background:#17404a}.ebb-top svg{width:22px;fill:none;stroke:var(--gold);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.ebb [data-ft=mute][aria-pressed=true] .off{display:none}.ebb [data-ft=mute][aria-pressed=false] path:not(.off){opacity:.5}
.ebb-say{position:absolute;left:var(--sx,0);width:var(--sw,100%);top:var(--sy,0);margin:0;text-align:center;font:700 clamp(14px,1.5vw,20px)/1.25 var(--serif);color:var(--pale);text-shadow:0 1px 3px #000,0 0 12px #000;pointer-events:none;min-height:1.3em;isolation:isolate}.ebb-say:not(:empty)::before{content:'';position:absolute;z-index:-1;inset:-3px 18%;background:radial-gradient(closest-side,#031016d0,#03101600)}.ebb-say.win{color:#ffe19a}.ebb-say.quiet{color:#bcd0c9}.ebb-say.err{color:#ffc0a0}
.ebb-grid{position:absolute;left:var(--sx,0);width:var(--sw,0);top:calc(var(--sy,0px) - var(--sw,0px)*.6);height:calc(var(--sw,0px)*.6);pointer-events:none}
.ebb-console{position:absolute;inset:auto 0 0;height:var(--con,98px);display:grid;grid-template-columns:128px minmax(190px,1fr) 150px auto minmax(210px,.9fr);gap:8px 18px;align-items:center;padding:8px 18px;background:linear-gradient(#0d2a30,#071a20);border-top:2px solid #a67a38;box-shadow:0 -1px 0 #f1d08c40 inset,0 -10px 30px #0008}
.ebb-console span{display:block;white-space:nowrap;font-size:11px;letter-spacing:.03em;color:#a9c3ba}.ebb-console .money strong,.ebb-console .pay strong{display:block;font:700 23px/1.15 var(--serif);color:#fff3d4;font-variant-numeric:tabular-nums;white-space:nowrap}.ebb-console .pay{text-align:center}.ebb-console .pay strong{font-size:27px;color:#ffdf95}.ebb-console .pay em{display:block;min-height:15px;font:12px/1.2 Arial,sans-serif;color:#bcd0c9;white-space:nowrap}
.ebb-console .stake{display:block;min-width:0}.ebb-console .stake [data-stake-field]{display:flex!important;width:100%!important;min-height:46px;margin-top:3px;border:1px solid #6f8f7f;border-radius:10px!important;background:#061419!important}.ebb-console .stake [data-stake-field]:focus-within{border-color:#f1d08c}.ebb-console .stake input{text-align:center;font:700 19px var(--serif)!important;color:#fff3d4!important}.ebb-console .stake select{color:#fff3d4;background:#061419}
.ebb-console .modes{display:flex;gap:6px;align-items:center}.ebb-console .modes button,.ebb-console .modes select{min-height:44px;padding:6px 10px;border-radius:10px;background:#10323a;border:1px solid #57857d;font-weight:700;font-size:13px}.ebb-console .modes button{min-width:70px}.ebb-console .modes button:hover:not(:disabled){background:#194650}.ebb-console .modes button[aria-pressed=true]{background:linear-gradient(#e5b861,#a8772d);color:#241503;border-color:#ffe7ae}
.ebb .ebb-spin{height:66px;border-radius:14px;border:2px solid #f4d48f;background:linear-gradient(#e9bd66,#b07a2c 60%,#8a5a1d);color:#2a1704;font:700 22px var(--serif);display:flex;align-items:center;justify-content:center;gap:10px;box-shadow:inset 0 1px 0 #fff3c9,0 4px 16px #0009}.ebb-spin:hover:not(:disabled){filter:brightness(1.08)}.ebb-spin:active:not(:disabled){transform:translateY(1px)}.ebb-spin svg{width:34px;flex:none;fill:none;stroke:#3a2106;stroke-width:2.6;stroke-linejoin:round}.ebb-console .ebb-spin span{font-size:inherit;letter-spacing:0;color:inherit;display:inline;white-space:normal}.ebb-spin.run svg{animation:ebb-turn 1.1s linear infinite}@keyframes ebb-turn{to{transform:rotate(1turn)}}.ebb-spin.skip{background:linear-gradient(#1c525a,#10343b);color:#ffe9bd;border-color:#86b6a8}.ebb-spin.skip svg{stroke:#ffe9bd}
.ebb-note{position:absolute;right:18px;bottom:calc(var(--con,98px) + 6px);margin:0;font-size:12px;color:#bcd0c9;text-shadow:0 1px 2px #000;pointer-events:none}
@media(max-width:1100px){.ebb-console{grid-template-columns:104px minmax(140px,1fr) 104px auto minmax(150px,220px);gap:8px 12px;padding:8px 12px}.ebb-console .money strong{font-size:18px}.ebb-console .pay strong{font-size:22px}.ebb-console .modes button{min-width:58px;padding:6px 8px}.ebb .ebb-spin{font-size:18px}.ebb-spin svg{width:26px}}
.ebb.portrait .ebb-console{grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;grid-template-areas:'money pay spin' 'stake stake spin' 'modes modes spin';padding:8px 12px calc(8px + env(safe-area-inset-bottom));gap:7px 12px}.ebb.portrait .money{grid-area:money;align-self:start}.ebb.portrait .pay{grid-area:pay;align-self:start;text-align:left}.ebb.portrait .stake{grid-area:stake}.ebb.portrait .stake>span{display:none}.ebb.portrait .modes{grid-area:modes}.ebb.portrait .ebb .ebb-spin,.ebb.portrait .ebb-spin{grid-area:spin;width:108px;height:100%;min-height:120px;flex-direction:column;font-size:17px;padding:4px}.ebb.portrait .ebb-spin svg{width:42px}.ebb.portrait .modes button,.ebb.portrait .modes select{flex:1}.ebb.portrait .pay strong{font-size:22px}.ebb.portrait .money strong{font-size:20px}.ebb.portrait .ebb-top{padding:0 10px;gap:8px}.ebb.portrait .ebb-top h1{font-size:17px}.ebb.portrait.free .ebb-top h1{display:none}.ebb.portrait .ebb-free{font-size:13px;padding:7px 10px}
.ebb.short .ebb-console{padding:4px 12px;grid-template-columns:96px minmax(130px,1fr) 96px auto minmax(140px,200px)}.ebb.short .ebb-spin{height:50px}.ebb.short .stake>span,.ebb.short .pay em{display:none}.ebb.short .ebb-top h1{font-size:16px}.ebb.short .ebb-top nav button{width:40px;height:40px}
.ebb.compact-console .ebb-console{
  grid-template-columns:minmax(76px,1fr) minmax(134px,1.5fr) minmax(68px,.9fr);
  grid-template-rows:minmax(18px,1fr) 44px;
  grid-template-areas:'money pay spin' 'stake modes spin';
  gap:3px 5px;padding:3px 5px 5px;
}
.ebb.compact-console .money,.ebb.compact-console .pay{display:flex;align-items:baseline;justify-content:center;gap:4px;min-width:0;flex-wrap:wrap;line-height:1}
.ebb.compact-console .money{grid-area:money}.ebb.compact-console .pay{grid-area:pay}
.ebb.compact-console .money span,.ebb.compact-console .pay span{font-size:10px}
.ebb.compact-console .money strong,.ebb.compact-console .pay strong{font-size:15px}
.ebb.compact-console .pay em,.ebb.compact-console .stake>span:first-child{display:none}
.ebb.compact-console .stake{grid-area:stake}
.ebb.compact-console .stake [data-stake-field]{min-height:40px;margin-top:0}
.ebb.compact-console .modes{grid-area:modes;display:grid;grid-template-columns:minmax(0,1fr) minmax(36px,.8fr) minmax(0,1fr);gap:2px}
.ebb.compact-console .modes button,.ebb.compact-console .modes select{min-width:0;width:100%;padding:2px;font-size:11px}
.ebb.compact-console .ebb-spin{grid-area:spin;min-width:0;width:100%;height:100%;flex-direction:column;gap:2px;padding:2px;font-size:15px}
.ebb.compact-console .ebb-spin svg{width:22px}
@media(max-width:350px){.ebb.portrait .ebb-spin{width:88px;font-size:15px}.ebb.portrait .money strong,.ebb.portrait .pay strong{font-size:17px}.ebb.portrait .ebb-console span{font-size:10px}.ebb.portrait .ebb-console .ebb-spin span{font-size:15px}}
@media(prefers-reduced-motion:reduce){.ebb.shake .ebb-bg,.ebb-spin.run svg{animation:none}}
.ebb-dialog{max-width:min(680px,92vw)}
/* Startup pictures: the card covers the scene until the stage is decoded and fades in late, so a warm cache never flashes it. */
.ebb[data-assets=loading]>:not(.ebb-load),.ebb[data-assets=error]>:not(.ebb-load){visibility:hidden}
.ebb-load{position:absolute;inset:0;z-index:30;display:grid;place-items:center;padding:20px;background:radial-gradient(ellipse at 50% 40%,#123843,#06161c 62%,#030c10);transition:opacity .45s,visibility 0s .45s;animation:ebb-load-in .3s .18s both}
.ebb[data-assets=ready] .ebb-load{animation:none;opacity:0;visibility:hidden;pointer-events:none}
.ebb-load-card{display:grid;justify-items:center;gap:14px;width:min(360px,100%);padding:24px 26px 22px;border-radius:14px;background:linear-gradient(#0c272df2,#06181df2);border:1px solid #b98b45;box-shadow:0 0 0 4px #06161c,0 0 0 5px #b98b4566,0 18px 40px #000a;text-align:center}
.ebb-load-card svg{width:46px;height:46px;fill:none;stroke:var(--gold);stroke-width:1.6;stroke-linejoin:round;filter:drop-shadow(0 0 10px #efc47b70)}
.ebb[data-assets=loading] .ebb-load-card svg{animation:ebb-load-turn 6s linear infinite}
.ebb-load strong{font:700 20px/1.25 var(--serif);letter-spacing:.04em;color:var(--gold);text-shadow:0 2px 6px #000}
.ebb-load progress{display:block;width:100%;height:10px;appearance:none;-webkit-appearance:none;border:1px solid #b98b45;border-radius:99px;overflow:hidden;background:#041014;accent-color:#efc47b}
.ebb-load progress::-webkit-progress-bar{background:#041014}
.ebb-load progress::-webkit-progress-value{background:linear-gradient(90deg,#3fb7ad,#efc47b);border-radius:99px;transition:width .25s}
.ebb-load progress::-moz-progress-bar{background:linear-gradient(90deg,#3fb7ad,#efc47b)}
.ebb-load p{margin:0;min-height:1.4em;font:400 14px/1.4 Arial,Helvetica,sans-serif;color:#cfe0d9}
.ebb[data-assets=error] .ebb-load-card svg{stroke:#ffc0a0;filter:none}
.ebb-load-retry{min-height:46px;padding:8px 24px;border-radius:99px;border:1px solid #fff6d8;background:linear-gradient(#fff0bd,#dca748);color:#1d2a1c!important;font:700 15px/1 var(--serif)!important}
.ebb-load-retry[hidden]{display:none}
@keyframes ebb-load-in{from{opacity:0}to{opacity:1}}
@keyframes ebb-load-turn{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.ebb-load,.ebb-load *{animation:none!important;transition:none!important}}
/* Narrow phone (320 px): the title gives way to the menu buttons, smaller type first and an ellipsis last. */
@container ebbtop (max-width:380px){.ebb .ebb-top{gap:8px}.ebb.portrait .ebb-top h1,.ebb .ebb-top h1{font-size:min(17px,4.5cqw)}.ebb .ebb-top nav{gap:6px}}
`;
