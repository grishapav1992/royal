# Clears a painted background (white, checkerboard or flat colour) by flood fill from the border. python3 clean-bg.py <in> <out>
import sys
from PIL import Image
src,dst=sys.argv[1],sys.argv[2]
im=Image.open(src).convert('RGBA'); px=im.load(); w,h=im.size
corner=[px[2,2],px[w-3,2],px[2,h-3],px[w-3,h-3]]
if all(c[3]<20 for c in corner):
    im.save(dst); print(src,'already transparent'); sys.exit()
neutral=all(max(c[:3])-min(c[:3])<20 and c[0]>110 for c in corner)
def bg(p):
    if p[3]<=20: return True
    if neutral: return max(p[:3])-min(p[:3])<24 and p[0]>105
    return any(sum(abs(p[i]-c[i]) for i in range(3))<60 for c in corner)
seen=bytearray(w*h); stack=[(x,0) for x in range(w)]+[(x,h-1) for x in range(w)]+[(0,y) for y in range(h)]+[(w-1,y) for y in range(h)]; n=0
while stack:
    x,y=stack.pop()
    if x<0 or y<0 or x>=w or y>=h or seen[y*w+x]: continue
    seen[y*w+x]=1
    if bg(px[x,y]):
        if px[x,y][3]>20: px[x,y]=(0,0,0,0); n+=1
        stack+=[(x+1,y),(x-1,y),(x,y+1),(x,y-1)]
im.save(dst); print(src,'cleared',n)
