"""Resize the ambientCG (CC0) source maps into the small JPGs build.py inlines.

    python vendor/textures/prep.py <folder with the unpacked ambientCG 1K-JPG sets>

Each set is unpacked into <folder>/<AssetId>/ as downloaded from
https://ambientcg.com/get?file=<AssetId>_1K-JPG.zip
"""
import sys
from pathlib import Path
from PIL import Image

OUT = Path(__file__).resolve().parent
SETS = {                 # our name: (ambientCG asset, size, maps)
    'grass': ('Grass004', 512, ['Color', 'NormalGL']),
    'soil': ('Ground037', 512, ['Color', 'NormalGL']),
    'slabs': ('Bricks066', 512, ['Color', 'NormalGL']),
    'cobbles': ('PavingStones070', 512, ['Color', 'NormalGL']),
    'plaster': ('Plaster001', 512, ['Color', 'NormalGL']),
    'boards': ('WoodSiding008', 512, ['Color', 'NormalGL']),
    'brick': ('Bricks059', 512, ['Color', 'NormalGL']),
    'roof': ('RoofingTiles006', 512, ['Color', 'NormalGL']),
    'bark': ('Bark014', 256, ['Color', 'NormalGL']),
    'concrete': ('Concrete034', 512, ['Color']),
    'leaves': ('LeafSet024', 512, ['Color', 'Opacity']),
}


def main() -> None:
    src = Path(sys.argv[1])
    for name, (asset, size, maps) in SETS.items():
        for m in maps:
            im = Image.open(src / asset / f'{asset}_1K-JPG_{m}.jpg').convert('L' if m == 'Opacity' else 'RGB')
            im = im.resize((size, size), Image.LANCZOS)
            out = OUT / f'{name}_{m.lower()}.jpg'
            im.save(out, quality=82 if m == 'Color' else 88, optimize=True)
            print(out.name, out.stat().st_size)


if __name__ == '__main__':
    main()
