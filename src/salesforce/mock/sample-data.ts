/**
 * Records in the style of the sample data a new Salesforce Developer Edition org ships with: a handful
 * of accounts and 26 cases numbered from 00001000. They are here so the mock behaves like a real new
 * org in the ways that matter to CasePilot: seeded case numbers start after these, the open queue holds
 * cases CasePilot did not seed, and their picklist values are the org's defaults, not the fixtures'.
 * The names and subjects are invented for this repository.
 */
export const SAMPLE_ACCOUNTS: Array<Record<string, unknown>> = [
  { Name: "Northwind Grid Services", Type: "Customer - Direct", Industry: "Energy", NumberOfEmployees: 1200 },
  { Name: "Larkspur Textiles", Type: "Customer - Direct", Industry: "Apparel", NumberOfEmployees: 9000 },
  { Name: "Quarry Hill Hotels", Type: "Customer - Channel", Industry: "Hospitality", NumberOfEmployees: 3500 },
  { Name: "Tidewater Freight", Type: "Customer - Channel", Industry: "Transportation", NumberOfEmployees: 600 },
  { Name: "Ostrander Labs", Type: "Prospect", Industry: "Biotechnology", NumberOfEmployees: 140 },
];

const SUBJECTS: Array<[string, string, string, string]> = [
  ["Generator GX-200 will not start after power cut", "Electrical", "High", "Closed"],
  ["Request for wiring diagram for GX-200", "Electrical", "Low", "Closed"],
  ["Seeking guidance on installation clearances", "Structural", "Medium", "Closed"],
  ["Unit overheating under sustained load", "Mechanical", "High", "Working"],
  ["Control panel display flickers", "Electronic", "Medium", "New"],
  ["Fuel gauge reads empty when tank is full", "Electronic", "Low", "Closed"],
  ["Noise from cooling fan at startup", "Mechanical", "Low", "Closed"],
  ["Transfer switch trips during load test", "Electrical", "High", "Escalated"],
  ["Warranty question for replaced alternator", "Other", "Low", "Closed"],
  ["Maintenance schedule for coastal sites", "Other", "Medium", "Closed"],
  ["Battery charger fault light on", "Electrical", "Medium", "New"],
  ["Oil pressure sensor replacement steps", "Mechanical", "Medium", "Closed"],
  ["Remote monitoring module offline", "Electronic", "High", "Working"],
  ["Exhaust bracket cracked on delivery", "Structural", "Medium", "Closed"],
  ["Unit shuts down after ten minutes", "Mechanical", "High", "Closed"],
  ["Need replacement air filters, part number", "Other", "Low", "Closed"],
  ["Startup delay longer than specified", "Electrical", "Medium", "New"],
  ["Corrosion on enclosure hinges", "Structural", "Low", "Closed"],
  ["Load bank test procedure", "Other", "Low", "Closed"],
  ["Firmware update for controller", "Electronic", "Medium", "Closed"],
  ["Voltage regulator unstable", "Electrical", "High", "Closed"],
  ["Vibration at mounting pads", "Mechanical", "Medium", "Closed"],
  ["Access door seal leaking", "Structural", "Low", "New"],
  ["Training request for site technicians", "Other", "Low", "Closed"],
  ["Coolant leak near radiator hose", "Mechanical", "High", "Closed"],
  ["Paperwork for annual inspection", "Other", "Low", "Closed"],
];

export const SAMPLE_CASES: Array<Record<string, unknown>> = SUBJECTS.map(([Subject, Type, Priority, Status], i) => ({
  Subject,
  Description: `${Subject}. Reported by the site manager.`,
  Type,
  Priority,
  Status,
  Origin: ["Phone", "Email", "Web"][i % 3],
  Reason: "Performance",
}));
