# Splits a 4x4 sheet into 256x384 cells and clears the painted background by flood fill from the cell border.
import sys
from PIL import Image
from collections import deque
def clean(cell, step=14):
    cell=cell.convert('RGBA'); px=cell.load(); w,h=cell.size
    seen=set(); q=deque()
    for x in range(w): q.extend([(x,0),(x,h-1)])
    for y in range(h): q.extend([(0,y),(w-1,y)])
    seen.update(q)
    while q:
        x,y=q.popleft(); c=px[x,y]
        for nx,ny in((x+1,y),(x-1,y),(x,y+1),(x,y-1)):
            if 0<=nx<w and 0<=ny<h and (nx,ny) not in seen:
                n=px[nx,ny]
                if max(abs(n[0]-c[0]),abs(n[1]-c[1]),abs(n[2]-c[2]))<step and max(n[:3])>40:
                    seen.add((nx,ny)); q.append((nx,ny))
    for x,y in seen:
        r,g,b,_=px[x,y]; px[x,y]=(r,g,b,0)
    return cell
for name in sys.argv[1:]:
    im=Image.open(f'raw/{name}.png').convert('RGBA')
    for r in range(4):
        for col in range(4):
            clean(im.crop((col*256,r*384,col*256+256,r*384+384))).save(f'cells/{name}-{r}{col}.png')
    print(name)
