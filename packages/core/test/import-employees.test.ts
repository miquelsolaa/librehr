import { describe, expect, it } from "vitest";
import { validateEmployeeCsv } from "../src/index.js";

// EMP-006: the import stores what the file says and nothing else.
describe("validateEmployeeCsv: optional columns are never invented", () => {
  it("leaves absent optional values undefined", () => {
    const result = validateEmployeeCsv(
      "firstName,lastName,email\nMarta,Garcia,marta@librehr.test",
    );
    expect(result.valid).toBe(true);
    expect(result.parsedRows[0]).toEqual({
      firstName: "Marta",
      lastName: "Garcia",
      email: "marta@librehr.test",
      nationalId: undefined,
      iban: undefined,
      jobTitle: undefined,
      employmentType: undefined,
      departmentName: undefined,
      locationName: undefined,
      startDate: undefined,
    });
  });

  it("reads job title, contract type and location from the file", () => {
    const result = validateEmployeeCsv(
      "firstName,lastName,email,jobTitle,employmentType,location\nPau,Roca,pau@librehr.test,Designer,temporal, Girona ",
      { knownLocationNames: new Set(["girona"]) },
    );
    expect(result.valid).toBe(true);
    expect(result.parsedRows[0]).toMatchObject({
      jobTitle: "Designer",
      employmentType: "temporal",
      locationName: "Girona",
    });
  });

  it("needs job title and contract type together, per row", () => {
    const result = validateEmployeeCsv(
      `firstName,lastName,email,jobTitle,employmentType
Marta,Garcia,marta@librehr.test,Engineer,
Pau,Roca,pau@librehr.test,,temporal
Joan,Vila,joan@librehr.test,,
Aina,Soler,aina@librehr.test,Analyst,${"x".repeat(101)}`,
    );
    expect(result.valid).toBe(false);
    expect(result.parsedRows).toHaveLength(0);
    expect(result.errors).toEqual([
      {
        row: 2,
        field: "employmentType",
        message: "A contract type is required when a job title is given",
      },
      {
        row: 3,
        field: "jobTitle",
        message: "A job title is required when a contract type is given",
      },
      {
        row: 5,
        field: "employmentType",
        message: "Contract type must be at most 100 characters",
      },
    ]);
  });

  it("rejects a location the organization does not have", () => {
    const result = validateEmployeeCsv(
      "firstName,lastName,email,location\nMarta,Garcia,marta@librehr.test,Atlantis\nPau,Roca,pau@librehr.test,",
      { knownLocationNames: new Set(["girona"]) },
    );
    expect(result.errors).toEqual([
      { row: 2, field: "location", message: "Unknown or ambiguous location" },
    ]);
  });

  it("accepts snake_case headers and their documented aliases", () => {
    const result = validateEmployeeCsv(
      "first_name,last_name,email,tax_id,hire_date,job_title,contract_type,department_name,location_name\nMarta,Garcia,marta@librehr.test,12345678Z,2026-01-15,Engineer,indefinido,Sales,Girona",
      {
        knownDepartmentNames: new Set(["sales"]),
        knownLocationNames: new Set(["girona"]),
      },
    );
    expect(result.errors).toEqual([]);
    expect(result.parsedRows[0]).toEqual({
      firstName: "Marta",
      lastName: "Garcia",
      email: "marta@librehr.test",
      nationalId: "12345678Z",
      iban: undefined,
      jobTitle: "Engineer",
      employmentType: "indefinido",
      departmentName: "Sales",
      locationName: "Girona",
      startDate: "2026-01-15",
    });
  });
});

// EMP-006: real spreadsheet exports, not hand-written comma lists.
describe("validateEmployeeCsv: spreadsheet CSV", () => {
  const header = "firstName,lastName,email,department,jobTitle,employmentType";

  it("keeps a quoted comma inside its cell", () => {
    const result = validateEmployeeCsv(
      `${header}\nAna,Puig,ana@x.test,Ventas,"Técnica, nivel 2",indefinido`,
    );
    expect(result.errors).toEqual([]);
    expect(result.parsedRows[0]).toMatchObject({
      jobTitle: "Técnica, nivel 2",
      employmentType: "indefinido",
    });
  });

  it("reads a semicolon file with a BOM, as Spanish Excel saves it", () => {
    const result = validateEmployeeCsv(
      "\uFEFFfirstName;lastName;email;jobTitle;employmentType\r\n" +
        'Ana;"Puig; Vila";ana@x.test;"Jefa ""senior""";indefinido\r\n',
    );
    expect(result.errors).toEqual([]);
    expect(result.parsedRows[0]).toMatchObject({
      firstName: "Ana",
      lastName: "Puig; Vila",
      jobTitle: 'Jefa "senior"',
    });
  });

  it("refuses a row with more cells than the header", () => {
    const result = validateEmployeeCsv(
      `firstName,lastName,email\nAna,Puig,ana@x.test,extra\nPau,Roca,pau@x.test,`,
    );
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        row: 2,
        field: "csv",
        message: "Row has more cells than the header (4 for 3 columns)",
      },
    ]);
  });

  it("refuses an unterminated quote instead of guessing", () => {
    const result = validateEmployeeCsv(
      `firstName,lastName,email\nAna,"Puig,ana@x.test`,
    );
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        row: 2,
        field: "csv",
        message: "A quoted cell is never closed",
      },
    ]);
  });

  it("numbers rows as a spreadsheet shows them, blank rows included", () => {
    const result = validateEmployeeCsv(
      `firstName,lastName,email\n\n"Ana\nMaria",Puig,ana@x.test\n,Roca,pau@x.test`,
    );
    expect(result.errors).toEqual([
      { row: 4, field: "firstName", message: "First name is required" },
    ]);
  });
});
