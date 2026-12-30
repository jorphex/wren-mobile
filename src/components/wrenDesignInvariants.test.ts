import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function readConstObjectLiteral(
  filePath: string,
  constName: string,
): Record<string, string | number> {
  const sourceText = readFileSync(filePath, "utf8");
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  const result: Record<string, string | number> = {};
  let found = false;

  function visit(node: ts.Node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === constName &&
      node.initializer
    ) {
      let expr: ts.Expression = node.initializer;
      while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
        expr = expr.expression;
      }
      if (ts.isObjectLiteralExpression(expr)) {
        found = true;
        for (const prop of expr.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const key = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name)
              ? prop.name.text
              : undefined;
          if (!key) continue;
          if (ts.isNumericLiteral(prop.initializer)) {
            result[key] = Number(prop.initializer.text);
          } else if (ts.isStringLiteral(prop.initializer)) {
            result[key] = prop.initializer.text;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  assert.ok(
    found,
    `Expected exported const object ${constName} in ${filePath}`,
  );
  return result;
}

test("Wren design tokens preserve touch targets, minimum readable type, and dark transparent surface roles", () => {
  const targets = readConstObjectLiteral("src/design/wren.ts", "wrenTargets");
  assert.ok(
    typeof targets.action === "number" && targets.action >= 48,
    `wrenTargets.action must be >= 48 dp, got ${String(targets.action)}`,
  );
  assert.ok(
    typeof targets.input === "number" && targets.input >= 52,
    `wrenTargets.input must be >= 52 dp, got ${String(targets.input)}`,
  );

  const types = readConstObjectLiteral("src/design/wren.ts", "wrenType");
  assert.ok(Object.keys(types).length > 0, "wrenType must not be empty");
  for (const [role, size] of Object.entries(types)) {
    assert.ok(
      typeof size === "number" && size >= 12,
      `wrenType.${role} must be >= 12 px for legibility, got ${String(size)}`,
    );
  }

  const colors = readConstObjectLiteral("src/design/wren.ts", "wrenColors");
  assert.equal(colors.walletCanvas, "#070907");
  assert.equal(colors.filmFrame, "transparent");
});

test("WrenBackground renders pre-dithered static canvas without runtime gradient or SVG compositing", () => {
  const source = readFileSync("src/components/WrenBackground.tsx", "utf8");
  assert.match(source, /assets\/wren-canvas\.png/u);
  assert.doesNotMatch(source, /expo-linear-gradient|react-native-svg/u);
});
