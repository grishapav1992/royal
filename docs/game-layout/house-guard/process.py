# Turns sheet cells and pose answers into aligned guard cells of 384x448 (sheet scale) in out/.
# The source cell (256x384) sits at (64,64) inside the output cell, so raised arms keep room above the head.
# Feet baseline and hair-top line are matched to the source cell; skin is toned back to the old guard's brown.
import sys, json, os
from PIL import Image
from collections import deque
CW,CH,OX,OY=384,448,64,64
def clear(im, step=18):
    im=im.convert('RGBA'); px=im.load(); w,h=im.size
    seen=bytearray(w*h); q=deque()
    for x in range(w): q.extend([(x,0),(x,h-1)])
    for y in range(h): q.extend([(0,y),(w-1,y)])
    for x,y in q: seen[y*w+x]=1
    while q:
        x,y=q.popleft(); c=px[x,y]
        for nx,ny in((x+1,y),(x-1,y),(x,y+1),(x,y-1)):
            if 0<=nx<w and 0<=ny<h and not seen[ny*w+nx]:
                n=px[nx,ny]
                if max(abs(n[0]-c[0]),abs(n[1]-c[1]),abs(n[2]-c[2]))<step and min(n[:3])>150:
                    seen[ny*w+nx]=1; q.append((nx,ny))
    for i in range(w*h):
        if seen[i]:
            x,y=i%w,i//w; r,g,b,_=px[x,y]; px[x,y]=(r,g,b,0)
    # soften the white fringe left by antialiasing: near-white opaque pixels touching the cleared area
    for y in range(1,h-1):
        for x in range(1,w-1):
            if not seen[y*w+x]:
                r,g,b,a=px[x,y]
                if min(r,g,b)>200 and (seen[y*w+x-1] or seen[y*w+x+1] or seen[(y-1)*w+x] or seen[(y+1)*w+x]):
                    px[x,y]=(r,g,b,0)
    return im
def lines(im):
    px=im.load(); w,h=im.size; feet=hair=None
    for y in range(h-1,-1,-1):
        if any(px[x,y][3]>128 for x in range(0,w,2)): feet=y; break
    for y in range(h):
        if sum(1 for x in range(w) if px[x,y][3]>128 and max(px[x,y][:3])<45)>w*0.06: hair=y; break
    cols=[x for x in range(w) for y in range(max(0,feet-int((feet-hair)*.12)),feet) if px[x,y][3]>128]
    return feet,hair,(min(cols)+max(cols))/2
def tone(im):
    px=im.load(); w,h=im.size
    for y in range(h):
        for x in range(w):
            r,g,b,a=px[x,y]
            if a and r>g>b and r-b>50 and .42<g/r<.68:
                px[x,y]=(int(r*.685),int(g*.78),int(b*.9),a)
    return im
def place(cell, scale=1.0, dx=0, dy=0):
    out=Image.new('RGBA',(CW,CH),(0,0,0,0))
    if scale!=1.0: cell=cell.resize((round(cell.width*scale),round(cell.height*scale)),Image.LANCZOS)
    out.alpha_composite(cell,(OX+dx,OY+dy)) if dx>=-OX and dy>=-OY else out.paste(cell,(OX+dx,OY+dy),cell)
    return out
sheet=Image.open('raw/original-white.png')
def sheet_cell(rc):
    r,c=int(rc[0]),int(rc[1]); return clear(sheet.crop((c*256,r*384,c*256+256,r*384+384)))
os.makedirs('out',exist_ok=True)
src_lines={}
def src(rc):
    if rc not in src_lines: src_lines[rc]=lines(sheet_cell(rc))
    return src_lines[rc]
def pose(id, rc, keep_scale=False):
    raw=clear(Image.open(f'raw/{id}.png'))
    small=raw.resize((410,410),Image.LANCZOS)  # 1024/2.5; source cell sits at (76.8,12.8) in this frame
    f,hr,cx=lines(small); sf,shr,scx=src(rc)
    s=1.0 if keep_scale else (sf-shr)/max(1,(f-hr))
    if abs(s-1)>.25: s=1.0
    big=raw.resize((round(410*s),round(410*s)),Image.LANCZOS)
    f2,hr2,cx2=lines(big)
    out=Image.new('RGBA',(CW,CH),(0,0,0,0))
    out.alpha_composite(big,(0,0)) if False else None
    x=round(OX+scx-cx2); y=round(OY+sf-f2)
    out.paste(big,(x,y),big)
    return tone(out),s
def white_parts(im):
    """Enclosed near-white components of an output cell: list of (pixels, bbox)."""
    px=im.load(); w,h=im.size; seen=bytearray(w*h); parts=[]
    for y0 in range(h):
        for x0 in range(w):
            p=px[x0,y0]
            if seen[y0*w+x0] or p[3]<128 or min(p[:3])<235: continue
            q=[(x0,y0)]; seen[y0*w+x0]=1; pts=[]
            while q:
                x,y=q.pop(); pts.append((x,y))
                for nx,ny in((x+1,y),(x-1,y),(x,y+1),(x,y-1)):
                    if 0<=nx<w and 0<=ny<h and not seen[ny*w+nx]:
                        n=px[nx,ny]
                        if n[3]>=128 and min(n[:3])>=235: seen[ny*w+nx]=1; q.append((nx,ny))
            xs=[p[0] for p in pts]; ys=[p[1] for p in pts]
            parts.append((pts,(min(xs),min(ys),max(xs),max(ys))))
    return parts
EYES={}
def eyes(view):
    if view=='b': return []
    if view not in EYES:
        cell=Image.open(f"out/sheet-{ {'f':'00','r':'20'}[view] }.png")
        EYES[view]=[b for pts,b in white_parts(cell) if len(pts)>60]
    return EYES[view]
def fill_holes(path, view, margin=22):
    im=Image.open(path).convert('RGBA'); px=im.load(); keep=eyes(view); cleared=0
    for pts,(x0,y0,x1,y1) in white_parts(im):
        cx,cy=(x0+x1)/2,(y0+y1)/2
        if any(ex0-margin<=cx<=ex1+margin and ey0-margin<=cy<=ey1+margin for ex0,ey0,ex1,ey1 in keep): continue
        for x,y in pts: r,g,b,_=px[x,y]; px[x,y]=(r,g,b,0)
        cleared+=len(pts)
    im.save(path); return cleared

if __name__=='__main__':
    report={}
    for rc in ['00','01','02','03','20','21','22','23','30','33']:
        tone(place(sheet_cell(rc))).save(f'out/sheet-{rc}.png'); fill_holes(f'out/sheet-{rc}.png','frb'[[0,2,3].index(int(rc[0]))])
    PO={'f':'00','r':'20','b':'30'}
    only=sys.argv[1:]
    for name in sorted(os.listdir('raw')):
        id=name[:-4]
        if not name.endswith('.png') or id[:2] not in ('f-','r-','b-') or only and id not in only: continue
        rc={'f-carryA':'01','f-carryB':'02','r-carryA':'21','r-carryB':'22','b-carryA':'31','b-carryB':'32','b-fix-o31':'31','b-fix-o32':'32'}.get(id,PO[id[0]])
        im,s=pose(id,rc); im.save(f'out/{id}.png'); report[id]=[round(s,3),fill_holes(f'out/{id}.png',id[0])]
    json.dump(report,open('out/scales.json','w'),indent=1); print(report)
