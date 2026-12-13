# Processes the backup guards (polyclinic, bodyguard, vakhtyorsha): every source cell and pose answer is a 1024
# white square; the background is cleared, the figure is scaled by 0.4 (the 2.5x enlargement undone) and placed
# with its feet on row 432 and centred on its feet in a 384x448 cell. Enclosed white areas survive only where the
# standing cell of the same view has them (eyes, lenses, a white shirt). Then each guard's sheet is assembled.
import sys, os
from PIL import Image
from process import clear, white_parts
CW,CH,FEET=384,448,432
VIEWS={'front':'f','side':'r','back':'b'}
POSES=['stand','walkA','walkB','grab','carryA','carryB','throwA','throwB','look','inspect','blink','glanceL','glanceR','watch','fist1','fist2']
BACK=['stand','walkA','walkB','grab','carryA','carryB','throwA','throwB','look','inspect','fist1','fist2']
CELLS=[('front',p) for p in POSES]+[('side',p) for p in POSES]+[('back',p) for p in BACK]
def source(ch,view,pose):
    v=VIEWS[view]
    if pose=='stand': return f'src/cells/{ch}-{v}.png'
    if pose in('walkA','walkB'): return f'src/cells/{ch}-{v}{pose[-1]}.png'
    return f'raw/{ch}/{v}-{pose}.png'
def feet(im):
    px=im.load(); w,h=im.size
    f=next(y for y in range(h-1,-1,-1) if any(px[x,y][3]>128 for x in range(0,w,2)))
    cols=[x for x in range(w) for y in range(max(0,f-40),f+1) if px[x,y][3]>128]
    return f,(min(cols)+max(cols))/2
def place(path):
    im=clear(Image.open(path)).resize((410,410),Image.LANCZOS)
    f,cx=feet(im); out=Image.new('RGBA',(CW,CH),(0,0,0,0))
    out.paste(im,(round(CW/2-cx),FEET-f),im); return out
def keep_boxes(stand):
    return [b for pts,b in white_parts(stand) if len(pts)>12]
def fill(im,boxes,margin=14):
    px=im.load()
    for pts,(x0,y0,x1,y1) in white_parts(im):
        cx,cy=(x0+x1)/2,(y0+y1)/2
        if any(a-margin<=cx<=c+margin and b-margin<=cy<=d+margin for a,b,c,d in boxes): continue
        for x,y in pts: r,g,b_,_=px[x,y]; px[x,y]=(r,g,b_,0)
    return im
if __name__=='__main__':
    for ch in sys.argv[1:]:
        os.makedirs(f'out/{ch}',exist_ok=True)
        stands={view:place(source(ch,view,'stand')) for view in VIEWS}
        boxes={view:keep_boxes(im) for view,im in stands.items()}
        sheet=Image.new('RGBA',(288*8,336*((len(CELLS)+7)//8)),(0,0,0,0))
        heights={}
        for i,(view,pose) in enumerate(CELLS):
            path=source(ch,view,pose)
            if not os.path.exists(path): print('missing',ch,view,pose); continue
            im=stands[view].copy() if pose=='stand' else place(path)
            im=fill(im,boxes[view]); im.save(f'out/{ch}/{view}-{pose}.png')
            if pose=='stand':
                bb=im.getbbox(); heights[view]=(bb[3]-bb[1])*.75
            sheet.alpha_composite(im.resize((288,336),Image.LANCZOS),((i%8)*288,(i//8)*336))
        sheet.save(f'../../../public/assets/security/{ch}-v1.webp','WEBP',quality=92,method=6)
        print(ch,'stand height in game cell',heights)
