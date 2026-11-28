"""Read-only brand contract checks; run inside the development container."""
from pathlib import Path
import hashlib
import json
import re
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
if not Path('/.dockerenv').is_file():
    raise RuntimeError('Run brand checks inside the development container')
PUBLIC = ROOT / 'apps/console/public'
NS = {'svg': 'http://www.w3.org/2000/svg'}


class BrandAssets(unittest.TestCase):
    def test_primary_is_the_exact_brand_value_in_the_single_runtime_theme(self):
        css = (ROOT / 'apps/console/src/styles/globals.css').read_text()
        self.assertEqual(re.findall(r'--craft-600:\s*(#[0-9a-fA-F]+)', css), ['#d91a8c'])
        self.assertEqual(re.findall(r'--primary:\s*([^;]+)', css), ['var(--craft-600)'])

    def test_derived_symbols_preserve_official_geometry(self):
        official = ET.parse(ROOT / 'docs/brand/icon.svg').find('svg:g', NS)
        expected = [(p.attrib['d'], p.attrib['stroke-width']) for p in official]
        for name in ('icon-light', 'icon-dark', 'logo-light', 'logo-dark', 'logo-mono-light', 'logo-mono-dark'):
            with self.subTest(name=name):
                symbol = ET.parse(PUBLIC / 'brand' / f'{name}.svg').find('svg:g', NS)
                self.assertEqual(symbol.attrib['transform'], official.attrib['transform'])
                self.assertEqual([(p.attrib['d'], p.attrib['stroke-width']) for p in symbol], expected)

    def test_wordmarks_are_outlined_and_correctly_named(self):
        for theme in ('light', 'dark', 'mono-light', 'mono-dark'):
            svg = ET.parse(PUBLIC / 'brand' / f'logo-{theme}.svg')
            self.assertEqual(svg.find('svg:title', NS).text, 'sysCraft')
            self.assertIsNone(svg.find('svg:text', NS))
            self.assertIsNotNone(svg.find('svg:path', NS))

    def test_favicon_is_the_supplied_asset(self):
        self.assertEqual((PUBLIC / 'brand/favicon.svg').read_bytes(), (ROOT / 'docs/brand/favicon.svg').read_bytes())

    def test_local_font_hashes_and_licenses_are_retained(self):
        fonts = PUBLIC / 'fonts'
        sources = json.loads((fonts / 'SOURCES.json').read_text())
        delivered = [entry for entry in sources if entry['file'].endswith('.woff2')]
        self.assertEqual(len(delivered), 2)
        for entry in delivered:
            binary = (fonts / entry['file']).read_bytes()
            self.assertEqual(binary[:4], b'wOF2')
            self.assertEqual(hashlib.sha256(binary).hexdigest(), entry['sha256'])
        for family in ('spacegrotesk', 'jetbrainsmono'):
            self.assertIn('SIL OPEN FONT LICENSE', (fonts / f'{family}-OFL.txt').read_text())
        self.assertTrue((fonts / 'Inter-LICENSE.txt').is_file())


if __name__ == '__main__':
    unittest.main()
