import type { JSONSchema7, JSONSchema7Definition } from "json-schema";
import type { ToolDefinition } from "./tool";

const MAX_DESCRIPTION_CHARS = 200;

/** Harmless, in case a model copies the example as it is. */
const SAMPLES: Record<string, unknown> = {
  path: "path/to/file.txt",
  command: "ls",
  url: "https://example.com",
  pattern: "text to find",
  expression: "2 + 3",
};

const asSchema = (schema: JSONSchema7Definition | undefined): JSONSchema7 =>
  typeof schema === "object" ? schema : {};

/** The first of several possible schemas. One example is enough. */
const firstOption = (schema: JSONSchema7): JSONSchema7 =>
  asSchema(schema.anyOf?.[0] ?? schema.oneOf?.[0] ?? schema);

function typeName(schema: JSONSchema7): string {
  if (schema.enum)
    return schema.enum.map((each) => JSON.stringify(each)).join(" or ");
  const options = schema.anyOf ?? schema.oneOf;
  if (options)
    return options.map((each) => typeName(asSchema(each))).join(" or ");
  if (schema.type === "array")
    return `list of ${typeName(Array.isArray(schema.items) ? {} : asSchema(schema.items as JSONSchema7))}`;
  return [schema.type ?? "any value"].flat().join(" or ");
}

function sample(schema: JSONSchema7, name?: string): unknown {
  const option = firstOption(schema);
  if (option.default !== undefined) return option.default;
  if (option.enum) return option.enum[0];
  const type = [option.type].flat().find((each) => each !== "null");
  switch (type) {
    case "integer":
    case "number":
      return 1;
    case "boolean":
      return true;
    case "array":
      return [
        sample(
          Array.isArray(option.items)
            ? asSchema(option.items[0])
            : asSchema(option.items),
        ),
      ];
    case "object":
      return exampleInput(option);
    default:
      return (name !== undefined && SAMPLES[name]) || "text";
  }
}

/** The smallest valid input: the required fields only. */
function exampleInput({ properties = {}, required = [] }: JSONSchema7): object {
  return Object.fromEntries(
    required.map((name) => [name, sample(asSchema(properties[name]), name)]),
  );
}

function describeField(name: string, schema: JSONSchema7, needed: boolean) {
  const about = schema.description?.slice(0, MAX_DESCRIPTION_CHARS);
  return `${name}: ${typeName(schema)}, ${needed ? "required" : "optional"}${about ? ` - ${about}` : ""}`;
}

/**
 * Shows a model that got a call wrong how to write it: the field in question, or
 * else all fields, and a valid example.
 */
export function inputHelp(
  { name, inputSchema }: ToolDefinition,
  field?: string,
): string {
  const { properties = {}, required = [] } = inputSchema;
  const wanted =
    field !== undefined && Object.hasOwn(properties, field)
      ? [field]
      : Object.keys(properties);
  const fields = wanted.map((each) =>
    describeField(each, asSchema(properties[each]), required.includes(each)),
  );
  return [
    ...fields,
    `Example input for ${name}: ${JSON.stringify(exampleInput(inputSchema))}`,
  ].join("\n");
}
