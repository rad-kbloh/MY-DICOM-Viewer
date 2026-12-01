import type { DataSet, Element } from 'dicom-parser';

const RAW = `
0002,0000|UL|File Meta Information Group Length
0002,0001|OB|File Meta Information Version
0002,0002|UI|Media Storage SOP Class UID
0002,0003|UI|Media Storage SOP Instance UID
0002,0010|UI|Transfer Syntax UID
0002,0012|UI|Implementation Class UID
0002,0013|SH|Implementation Version Name
0008,0005|CS|Specific Character Set
0008,0008|CS|Image Type
0008,0012|DA|Instance Creation Date
0008,0013|TM|Instance Creation Time
0008,0016|UI|SOP Class UID
0008,0018|UI|SOP Instance UID
0008,0020|DA|Study Date
0008,0021|DA|Series Date
0008,0022|DA|Acquisition Date
0008,0023|DA|Content Date
0008,002A|DT|Acquisition DateTime
0008,0030|TM|Study Time
0008,0031|TM|Series Time
0008,0032|TM|Acquisition Time
0008,0033|TM|Content Time
0008,0050|SH|Accession Number
0008,0051|SQ|Issuer of Accession Number Sequence
0008,0060|CS|Modality
0008,0064|CS|Conversion Type
0008,0068|CS|Presentation Intent Type
0008,0070|LO|Manufacturer
0008,0080|LO|Institution Name
0008,0081|ST|Institution Address
0008,0090|PN|Referring Physician's Name
0008,0100|SH|Code Value
0008,0102|SH|Coding Scheme Designator
0008,0104|LO|Code Meaning
0008,1010|SH|Station Name
0008,1030|LO|Study Description
0008,103E|LO|Series Description
0008,1040|LO|Institutional Department Name
0008,1048|PN|Physician(s) of Record
0008,1050|PN|Performing Physician's Name
0008,1060|PN|Name of Physician(s) Reading Study
0008,1070|PN|Operators' Name
0008,1080|LO|Admitting Diagnoses Description
0008,1090|LO|Manufacturer's Model Name
0008,1110|SQ|Referenced Study Sequence
0008,1111|SQ|Referenced Performed Procedure Step Sequence
0008,1140|SQ|Referenced Image Sequence
0008,1150|UI|Referenced SOP Class UID
0008,1155|UI|Referenced SOP Instance UID
0008,2111|ST|Derivation Description
0008,2112|SQ|Source Image Sequence
0010,0010|PN|Patient's Name
0010,0020|LO|Patient ID
0010,0021|LO|Issuer of Patient ID
0010,0030|DA|Patient's Birth Date
0010,0032|TM|Patient's Birth Time
0010,0040|CS|Patient's Sex
0010,1000|LO|Other Patient IDs
0010,1001|PN|Other Patient Names
0010,1010|AS|Patient's Age
0010,1020|DS|Patient's Size
0010,1030|DS|Patient's Weight
0010,1040|LO|Patient's Address
0010,2160|SH|Ethnic Group
0010,21B0|LT|Additional Patient History
0010,4000|LT|Patient Comments
0012,0010|LO|Clinical Trial Sponsor Name
0012,0020|LO|Clinical Trial Protocol ID
0012,0062|CS|Patient Identity Removed
0012,0063|LO|De-identification Method
0018,0010|LO|Contrast/Bolus Agent
0018,0015|CS|Body Part Examined
0018,0020|CS|Scanning Sequence
0018,0021|CS|Sequence Variant
0018,0022|CS|Scan Options
0018,0023|CS|MR Acquisition Type
0018,0024|SH|Sequence Name
0018,0025|CS|Angio Flag
0018,0050|DS|Slice Thickness
0018,0060|DS|KVP
0018,0080|DS|Repetition Time
0018,0081|DS|Echo Time
0018,0082|DS|Inversion Time
0018,0083|DS|Number of Averages
0018,0084|DS|Imaging Frequency
0018,0085|SH|Imaged Nucleus
0018,0086|IS|Echo Number(s)
0018,0087|DS|Magnetic Field Strength
0018,0088|DS|Spacing Between Slices
0018,0089|IS|Number of Phase Encoding Steps
0018,0091|IS|Echo Train Length
0018,0093|DS|Percent Sampling
0018,0094|DS|Percent Phase Field of View
0018,0095|DS|Pixel Bandwidth
0018,1000|LO|Device Serial Number
0018,1020|LO|Software Version(s)
0018,1030|LO|Protocol Name
0018,1040|LO|Contrast/Bolus Route
0018,1041|DS|Contrast/Bolus Volume
0018,1050|DS|Spatial Resolution
0018,1060|DS|Trigger Time
0018,1088|IS|Heart Rate
0018,1090|IS|Cardiac Number of Images
0018,1100|DS|Reconstruction Diameter
0018,1110|DS|Distance Source to Detector
0018,1111|DS|Distance Source to Patient
0018,1120|DS|Gantry/Detector Tilt
0018,1130|DS|Table Height
0018,1140|CS|Rotation Direction
0018,1150|IS|Exposure Time
0018,1151|IS|X-Ray Tube Current
0018,1152|IS|Exposure
0018,1153|IS|Exposure in µAs
0018,1160|SH|Filter Type
0018,1164|DS|Imager Pixel Spacing
0018,1170|DS|Generator Power
0018,1190|DS|Focal Spot(s)
0018,1210|SH|Convolution Kernel
0018,1250|SH|Receive Coil Name
0018,1251|SH|Transmit Coil Name
0018,1310|US|Acquisition Matrix
0018,1312|CS|In-plane Phase Encoding Direction
0018,1314|DS|Flip Angle
0018,1316|DS|SAR
0018,5100|CS|Patient Position
0018,5101|CS|View Position
0018,9305|FD|Revolution Time
0018,9306|FD|Single Collimation Width
0018,9307|FD|Total Collimation Width
0018,9309|FD|Table Speed
0018,9310|FD|Table Feed per Rotation
0018,9311|FD|Spiral Pitch Factor
0020,000D|UI|Study Instance UID
0020,000E|UI|Series Instance UID
0020,0010|SH|Study ID
0020,0011|IS|Series Number
0020,0012|IS|Acquisition Number
0020,0013|IS|Instance Number
0020,0020|CS|Patient Orientation
0020,0032|DS|Image Position (Patient)
0020,0037|DS|Image Orientation (Patient)
0020,0052|UI|Frame of Reference UID
0020,0060|CS|Laterality
0020,0062|CS|Image Laterality
0020,0100|IS|Temporal Position Identifier
0020,0105|IS|Number of Temporal Positions
0020,1002|IS|Images in Acquisition
0020,1040|LO|Position Reference Indicator
0020,1041|DS|Slice Location
0020,4000|LT|Image Comments
0020,9056|SH|Stack ID
0020,9057|UL|In-Stack Position Number
0028,0002|US|Samples per Pixel
0028,0004|CS|Photometric Interpretation
0028,0006|US|Planar Configuration
0028,0008|IS|Number of Frames
0028,0010|US|Rows
0028,0011|US|Columns
0028,0030|DS|Pixel Spacing
0028,0034|IS|Pixel Aspect Ratio
0028,0100|US|Bits Allocated
0028,0101|US|Bits Stored
0028,0102|US|High Bit
0028,0103|US|Pixel Representation
0028,0106|US|Smallest Image Pixel Value
0028,0107|US|Largest Image Pixel Value
0028,0120|US|Pixel Padding Value
0028,1040|CS|Pixel Intensity Relationship
0028,1050|DS|Window Center
0028,1051|DS|Window Width
0028,1052|DS|Rescale Intercept
0028,1053|DS|Rescale Slope
0028,1054|LO|Rescale Type
0028,1055|LO|Window Center & Width Explanation
0028,1101|US|Red Palette Color Lookup Table Descriptor
0028,1102|US|Green Palette Color Lookup Table Descriptor
0028,1103|US|Blue Palette Color Lookup Table Descriptor
0028,1201|OW|Red Palette Color Lookup Table Data
0028,1202|OW|Green Palette Color Lookup Table Data
0028,1203|OW|Blue Palette Color Lookup Table Data
0028,2110|CS|Lossy Image Compression
0028,2112|DS|Lossy Image Compression Ratio
0028,3010|SQ|VOI LUT Sequence
0032,1032|PN|Requesting Physician
0032,1060|LO|Requested Procedure Description
0040,0244|DA|Performed Procedure Step Start Date
0040,0245|TM|Performed Procedure Step Start Time
0040,0253|SH|Performed Procedure Step ID
0040,0254|LO|Performed Procedure Step Description
0040,0275|SQ|Request Attributes Sequence
0040,1001|SH|Requested Procedure ID
0054,0016|SQ|Radiopharmaceutical Information Sequence
0054,1001|CS|Units
0054,1002|CS|Counts Source
0054,1100|CS|Randoms Correction Method
0054,1101|LO|Attenuation Correction Method
0054,1102|CS|Decay Correction
0054,1321|DS|Decay Factor
7FE0,0010|OW|Pixel Data
FFFE,E000|NA|Item
FFFE,E00D|NA|Item Delimitation Item
FFFE,E0DD|NA|Sequence Delimitation Item
`;

const dict = new Map<string, { vr: string; name: string }>();
for (const line of RAW.trim().split('\n')) {
  const [tag, vr, name] = line.split('|');
  dict.set('x' + tag.replace(',', '').toLowerCase(), { vr, name });
}

export function tagName(key: string): { vr: string; name: string } | undefined {
  return dict.get(key);
}

export interface TagRow {
  key: string;
  tag: string;
  vr: string;
  length: number;
  name: string;
  value: string;
  depth: number;
}

const BINARY = new Set(['OB', 'OW', 'OF', 'OD', 'OL', 'UN']);
const NUM: Record<string, [number, string]> = {
  US: [2, 'uint16'],
  SS: [2, 'int16'],
  UL: [4, 'uint32'],
  SL: [4, 'int32'],
  FL: [4, 'float'],
  FD: [8, 'double'],
};

function formatTag(key: string) {
  return `(${key.slice(1, 5).toUpperCase()},${key.slice(5, 9).toUpperCase()})`;
}

function elementValue(ds: DataSet, el: Element, vr: string): string {
  const key = el.tag;
  try {
    if (key === 'x7fe00010') return `<Pixel data, ${el.length === 0xffffffff || el.encapsulatedPixelData ? 'encapsulated' : el.length + ' bytes'}>`;
    if (vr === 'SQ') return `<Sequence: ${el.items?.length ?? 0} item(s)>`;
    if (NUM[vr]) {
      const [sz, fn] = NUM[vr];
      const n = Math.min(Math.floor(el.length / sz), 32);
      const out: string[] = [];
      for (let i = 0; i < n; i++) {
        const v = (ds as unknown as Record<string, (t: string, i: number) => number | undefined>)[fn](key, i);
        out.push(v === undefined ? '' : String(typeof v === 'number' && !Number.isInteger(v) ? +v.toPrecision(7) : v));
      }
      return out.join('\\') + (el.length / sz > 32 ? '…' : '');
    }
    if (vr === 'AT') return '<Attribute tag>';
    if (BINARY.has(vr)) {
      const n = Math.min(el.length, 16);
      const bytes: string[] = [];
      for (let i = 0; i < n; i++) bytes.push(ds.byteArray[el.dataOffset + i].toString(16).padStart(2, '0'));
      return `<Binary, ${el.length} bytes${n ? ': ' + bytes.join(' ') + (el.length > n ? ' …' : '') : ''}>`;
    }
    const s = (vr === 'UT' || vr === 'ST' || vr === 'LT' ? ds.text(key) : ds.string(key)) ?? '';
    return s.length > 300 ? s.slice(0, 300) + '…' : s;
  } catch {
    return '<unreadable>';
  }
}

export function listTags(ds: DataSet, depth = 0, out: TagRow[] = []): TagRow[] {
  const keys = Object.keys(ds.elements).sort();
  for (const key of keys) {
    const el = ds.elements[key];
    const d = dict.get(key);
    const isPrivate = parseInt(key.slice(1, 5), 16) % 2 === 1;
    const vr = el.vr ?? d?.vr ?? 'UN';
    out.push({
      key,
      tag: formatTag(key),
      vr,
      length: el.length === 0xffffffff ? -1 : el.length,
      name: d?.name ?? (isPrivate ? 'Private Tag' : 'Unknown'),
      value: elementValue(ds, el, vr === 'UN' && d ? d.vr : vr),
      depth,
    });
    if (el.items) {
      el.items.forEach((item, i) => {
        out.push({ key: key + '-i' + i, tag: '', vr: '', length: item.length, name: `Item #${i + 1}`, value: '', depth: depth + 1 });
        if (item.dataSet) listTags(item.dataSet, depth + 2, out);
      });
    }
  }
  return out;
}
