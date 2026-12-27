// Coordinates are in the 1672 by 941 cabinet artwork supplied by the owner.
// A target, its hinge and the light below it are independent pieces of the view.
type Cutout = readonly [box:string, outline:string];
const shapes: Cutout[] = [
  ['238 486 170 124','M242 605 Q242 584 264 570 C214 555 255 491 294 508 Q298 488 311 488 L341 487 Q352 483 362 509 C411 478 424 541 383 560 Q390 574 371 583 L399 594 L395 607 Z'],
  ['249 319 163 154','M269 466 Q263 442 288 428 C229 387 268 300 337 335 Q342 309 392 333 L384 369 Q432 377 386 408 L379 426 Q419 430 405 466 Z'],
  ['234 628 175 130','M239 754 Q241 729 266 715 Q221 691 277 666 Q285 618 335 631 Q380 630 390 667 Q394 679 382 686 Q404 711 391 733 L401 754 Z'],
  ['256 155 167 144','M268 289 Q272 268 286 259 L288 239 Q247 224 275 189 Q287 174 315 181 Q320 157 344 157 L366 155 Q381 155 387 190 Q432 174 416 222 L392 249 L397 263 Q423 270 410 294 L277 294 Z'],
  ['855 166 145 133','M857 274 L862 214 Q865 198 897 199 L897 185 Q925 157 960 184 L960 205 Q992 208 991 226 L991 278 Q985 295 952 295 L871 294 Q852 294 857 274 Z'],
  ['459 163 153 136','M474 289 Q456 244 514 206 Q483 176 532 166 Q564 155 582 180 L568 207 Q608 225 609 280 Q604 294 594 294 L487 294 Z'],
  ['456 343 173 110','M462 435 L477 400 L502 389 L508 368 L538 348 L585 348 L598 377 L615 381 L628 422 L594 449 L469 445 Z'],
  ['456 646 151 106','M460 689 L490 656 L543 649 L581 657 L603 690 L539 748 L521 747 L463 697 Z'],
  ['1041 158 139 138','M1100 184 Q1097 163 1114 166 Q1132 165 1129 184 L1137 198 L1152 198 Q1171 185 1176 206 L1154 237 L1162 250 Q1182 256 1170 274 Q1164 281 1152 272 L1132 272 L1122 288 L1096 288 L1083 272 L1069 272 Q1041 286 1048 254 L1058 250 L1068 235 L1053 217 Q1038 198 1062 193 L1090 198 Z'],
  ['849 634 171 128','M855 737 L922 656 L934 653 L948 663 L983 655 L993 636 L997 656 L1018 657 L1005 666 L1008 681 L991 675 L984 701 L925 757 L891 748 L876 754 Z'],
  ['860 339 132 122','M865 427 L925 363 Q999 292 985 367 L968 396 L902 458 Q872 453 865 427 Z'],
  ['1055 635 159 123','M1061 655 Q1061 641 1082 641 L1179 638 L1208 651 L1205 751 L1065 754 Z'],
  ['658 634 139 120','M667 678 L680 640 Q687 632 716 645 C728 651 673 716 729 720 C784 720 731 651 750 645 L771 637 Q780 634 792 691 Q796 745 745 753 L708 752 Q650 744 667 678 Z'],
  ['651 175 158 116','M657 209 L691 178 L774 178 L805 214 L744 285 L721 287 L659 222 Z'],
  ['858 486 145 126','M862 516 L878 590 L886 602 L925 601 L969 607 L996 522 Q999 514 987 509 L939 497 L929 494 L874 505 Z'],
  ['0 0 1 1',''], // Open safes display the gold target.
  ['1266 630 166 132','M1269 641 Q1270 630 1282 630 L1405 630 Q1416 630 1418 644 L1422 748 Q1421 758 1413 758 L1286 758 Q1274 757 1274 748 Z'],
  ['1242 318 169 158','M1261 331 L1404 325 L1408 461 L1264 466 Z'],
  ['1232 152 156 144','M1238 162 L1374 156 L1380 288 L1244 290 Z'],
  ['1251 488 166 128','M1257 500 Q1256 492 1269 492 L1397 489 Q1406 489 1408 502 L1413 598 Q1414 609 1402 609 L1271 609 Q1260 609 1261 599 Z'],
];

import type { CSSProperties } from 'react';
import { cabinetArt, idleGrid, type Story } from './story';
import type { Labels } from './i18n';

export function Stock() {
  return <svg aria-hidden="true" style={{ position: 'absolute', width: 0, height: 0 }}>
    <defs>
      <image id="dg-stock" width="1672" height="941" href={cabinetArt}/>
      {shapes.map(([,path], n) => <clipPath id={'dg-cut'+n} key={n}><path d={path}/></clipPath>)}
    </defs>
  </svg>;
}

export function Target({ id }: { id: number }) {
  const ref = id === 15 ? 6 : id;
  return <svg className={'sprite s'+id} aria-hidden="true" preserveAspectRatio="xMidYMax meet" viewBox={shapes[ref][0]}>
    <g clipPath={'url(#dg-cut'+ref+')'}><use href="#dg-stock"/></g>
  </svg>;
}

export function Board({ story, phase, t }: { story: Story | null; phase: string; t: Labels }) {
  const light = phase === 'fire' || phase === 'idle';
  const grid = story?.grid ?? idleGrid;
  return <div className={'dg-board '+phase} aria-label={t.field}>
    {grid.map((ids, i) => {
      const match = light && !!((story?.score?.matches ?? 0) & (1 << i));
      const extra = light && !match && !!((story?.score?.collected ?? 0) & (1 << i));
      return <div key={i} className={'row'+(match ? ' hit' : extra ? ' extra' : '')}>
        {ids.map((id, n) => <div className={'cell'+(id === 11 && story?.bonus && light ? ' trigger' : '')}
          style={{ '--n': n } as CSSProperties} role="img" key={n}
          aria-label={(n === 5 ? t.wanted+' · ' : '') + t.symbols[id]}>
          <div className="target"><Target id={n === 5 ? id + 16 : id}/></div>
          <i className="spring"/><i className="lamp"/>
        </div>)}
        {match && <i className="trace"/>}
      </div>;
    })}
  </div>;
}
