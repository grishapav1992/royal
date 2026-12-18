# Packs the processed guard cells (out/) into the game sheet: 288x336 cells, 8 per row, in the order of CELLS.
# The order is mirrored by GUARD_CELLS in src/game/securityGuardArt.ts. Left is the right profile flipped by the game.
import sys
from PIL import Image
POSES=['stand','walkA','walkB','point','grab','carryA','carryB','throwA','throwB','talk1','talk2','look','inspect','blink','glanceL','glanceR','watch','fist1','fist2']
BACK=['stand','walkA','walkB','point','grab','carryA','carryB','throwA','throwB','talk1','look','inspect','fist1','fist2']
SHEET={'f':{'stand':'sheet-00','walkA':'sheet-01','walkB':'sheet-02'},'r':{'stand':'sheet-20','walkA':'sheet-21','walkB':'sheet-22'},'b':{'stand':'sheet-30','walkA':'b-fix-o31','walkB':'b-fix-o32'}}
CELLS=[(v,p) for v,poses in (('f',POSES),('r',POSES),('b',BACK)) for p in poses]
W,H,COLS=288,336,8
def source(v,p): return SHEET[v].get(p,f'{v}-{p}')
if __name__=='__main__':
    rows=(len(CELLS)+COLS-1)//COLS
    sheet=Image.new('RGBA',(W*COLS,H*rows),(0,0,0,0))
    for i,(v,p) in enumerate(CELLS):
        cell=Image.open(f'out/{source(v,p)}.png').resize((W,H),Image.LANCZOS)
        sheet.alpha_composite(cell,((i%COLS)*W,(i//COLS)*H))
    sheet.save(sys.argv[1],'WEBP',quality=92,method=6) if sys.argv[1].endswith('.webp') else sheet.save(sys.argv[1],optimize=True)
    print(len(CELLS),'cells',sheet.size)
