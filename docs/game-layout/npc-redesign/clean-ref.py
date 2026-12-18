# Code-drawn hats leave hair showing above and behind them; the generator copies it. Paint that hair in the hat colour.
import sys
from PIL import Image
hexrgb=lambda h:tuple(int(h[i:i+2],16) for i in (1,3,5))
SETS={'gardener':('#b7b9b2','#719b60'),'hall-doorman':('#51352c','#904654'),'arkady':('#51352c','#904654'),'gosha':('#51352c','#3b3b44'),'lyonya':('#be6837','#55998f')}
for name,(hair,hat) in SETS.items():
    im=Image.open(f'src/{name}-ref.png').convert('RGB'); px=im.load(); w,h=im.size; W=w//4
    hair=hexrgb(hair); hat=hexrgb(hat); light=tuple(min(255,v+45) for v in hair); n=0
    for x in range(w):
        limit=int(h*(0.45 if 2*W<=x<3*W else 0.33))
        for y in range(limit):
            p=px[x,y]
            if min(sum(abs(p[i]-c[i]) for i in range(3)) for c in (hair,light))<50: px[x,y]=hat; n+=1
    im.save(f'src/{name}-ref-v2.png'); print(name,n)
