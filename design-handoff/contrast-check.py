def lum(h):
    h=h.lstrip('#'); r,g,b=[int(h[i:i+2],16)/255 for i in (0,2,4)]
    f=lambda c: c/12.92 if c<=0.03928 else ((c+0.055)/1.055)**2.4
    return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b)
def cr(a,b):
    la,lb=lum(a),lum(b); 
    if la<lb: la,lb=lb,la
    return (la+0.05)/(lb+0.05)
pairs=[
("text on page","#F3F5F8","#0A0C10",4.5),
("text on surface-1","#F3F5F8","#10141B",4.5),
("text on surface-2","#F3F5F8","#171C26",4.5),
("muted on page","#9AA3B2","#0A0C10",4.5),
("muted on surface-1","#9AA3B2","#10141B",4.5),
("muted on surface-2","#9AA3B2","#171C26",4.5),
("white on primary","#FFFFFF","#D0232B",4.5),
("white on primary hover","#FFFFFF","#DC2F37",4.5),
("white on primary pressed","#FFFFFF","#B11B20",4.5),
("primary vs surface-1 (button edge)","#D0232B","#10141B",3),
("accent yellow on page","#F4C942","#0A0C10",4.5),
("accent yellow on surface-2","#F4C942","#171C26",4.5),
("ink on yellow","#1A1405","#F4C942",4.5),
("input border on surface-1","#6B7588","#10141B",3),
("input border on surface-2","#6B7588","#171C26",3),
("hairline border on page (decor)","#262C3A","#0A0C10",0),
("focus ring on page","#F4C942","#0A0C10",3),
("focus ring on turf","#F4C942","#33743A",3),
("white focus on turf","#FFFFFF","#33743A",3),
("success text on surface-1","#4ADE80","#10141B",4.5),
("danger text on surface-1","#FF7A80","#10141B",4.5),
("danger text on page","#FF7A80","#0A0C10",4.5),
("warning text on surface-1","#F5A524","#10141B",4.5),
("gold ink on gold light","#1A1405","#F9E79A",4.5),
("gold ink on gold mid","#1A1405","#D8A738",4.5),
("gold ink on gold dark","#1A1405","#B9872A",4.5),
("kit ink on kit white","#0E0F0F","#FEFEFE",4.5),
("kit muted on kit white","#5B6472","#FEFEFE",4.5),
("white on turf dark (open spot label)","#FFFFFF","#2B6631",4.5),
("white on turf light","#FFFFFF","#33743A",4.5),
("pitch line vs turf light","#D8E6D9","#33743A",3),
("photo panel fig vs navy","#8D8AC9","#181647",3),
("text on navy","#F3F5F8","#181647",4.5),
("white on jalur red","#FFFFFF","#B11B20",4.5),
("disabled text on surface-2","#6B7588","#171C26",0),
]
for n,a,b,need in pairs:
    c=cr(a,b); print(f"{n:42s} {a} on {b}  {c:5.2f}:1  {'pass' if c>=need else 'FAIL'} (needs {need})")
