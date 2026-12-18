import sys,os
from PIL import Image, ImageDraw
names=[n[:-4] for n in sorted(os.listdir('out')) if n.endswith('.png') and (not sys.argv[1:] or n[:-4] in sys.argv[1:])]
cols=8; W,H=288,336
s=Image.new('RGBA',(W*cols,(H+20)*((len(names)+cols-1)//cols)),(231,222,203,255)); d=ImageDraw.Draw(s)
for i,n in enumerate(names):
    x,y=(i%cols)*W,(i//cols)*(H+20)
    s.alpha_composite(Image.open(f'out/{n}.png').resize((W,H)),(x,y+20)); d.text((x+6,y+4),n,fill=(0,0,0,255))
s.convert('RGB').save('contact.png'); print(len(names))
