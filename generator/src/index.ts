import 'dotenv/config';
import path from 'path';
import { loadConfig, providerFromConfig, ConfigError, formatIssues, OutputTarget } from './config';
import { FieldTypeError, PROVIDER_LABELS } from './field-types';
import { SchemaParser } from './parser';
import { buildSchemaIr } from './ir';
import { CodeGenerator } from './code-generator';
import { MetadataGenerator } from './metadata-generator';
import { PythonGenerator } from './python-generator';
import { DotnetGenerator } from './dotnet-generator';
import { GolangGenerator } from './golang-generator';
import { RustGenerator } from './rust-generator';
import { JavaGenerator } from './java-generator';
import { KotlinGenerator } from './kotlin-generator';
import { SwiftGenerator } from './swift-generator';

import fs from 'fs';

function clearGeneratedFiles(outputDir: string, extension: string) {
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
    return;
  }

  for (const entry of fs.readdirSync(outputDir)) {
    const fullPath = path.join(outputDir, entry);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) continue;
    if (entry.endsWith(extension)) {
      fs.unlinkSync(fullPath);
    }
  }
}

function clearGeneratedPythonFiles(outputDir: string) {
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
    return;
  }

  // Delete generated .py files but preserve hand-maintained adapter.
  const preserve = new Set(['an5_adapter.py']);
  for (const entry of fs.readdirSync(outputDir)) {
    const fullPath = path.join(outputDir, entry);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) continue;
    if (entry.endsWith('.py') && !preserve.has(entry)) {
      fs.unlinkSync(fullPath);
    }
  }
}

async function main() {
  // Loaded through the validating loader, so a mistyped key or a wrong type
  // stops here instead of quietly generating somewhere else.
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`❌ ${err.message}:`);
      console.error(formatIssues(err.issues));
      process.exit(1);
    }
    console.warn('⚠️ Could not load an5Orm.config.js/.cjs, using defaults.', err);
    config = loadConfig(path.join(process.cwd(), 'no-such-dir'));
  }

  const { rootDir } = config;
  const schemaDir = config.outputs.schemaDir;
  const outputTypesDir = config.outputs.typescriptDir;
  const outputMetadataPath = config.outputs.typescriptMetadataFile;
  const outputPythonMetadataPath = config.outputs.pythonMetadataFile;
  const outputDotnetDir = config.outputs.dotnetDir;
  const outputGolangDir = config.outputs.golangDir;
  const outputRustDir = config.outputs.rustDir;
  const outputJavaDir = config.outputs.javaDir;
  const outputKotlinDir = config.outputs.kotlinDir;
  const outputSwiftDir = config.outputs.swiftDir;
  const generateMetadata = config.config.generation.generateMetadata;
  const allTargets: readonly OutputTarget[] = ['typescript', 'python', 'dotnet', 'golang', 'rust', 'java', 'kotlin', 'swift'];
  const enabledOutputs = new Set<OutputTarget>(config.configuredOutputs ?? allTargets);

  console.log('🚀 Starting ORM generation...');

  // The target provider comes from the connection string: both the allowed
  // field types and the SQL follow it, instead of one shared list.
  const provider = providerFromConfig(config.config, process.env);
  console.log(`🗄️  Provider: ${PROVIDER_LABELS[provider]} (${provider})`);

  try {
    if (enabledOutputs.has('typescript')) {
      clearGeneratedFiles(outputTypesDir, '.ts');
      if (generateMetadata && fs.existsSync(outputMetadataPath)) {
        fs.unlinkSync(outputMetadataPath);
      }
    }
    if (enabledOutputs.has('dotnet')) clearGeneratedFiles(outputDotnetDir, '.cs');
    if (enabledOutputs.has('golang')) clearGeneratedFiles(outputGolangDir, '.go');
    if (enabledOutputs.has('rust')) clearGeneratedFiles(path.join(outputRustDir, 'src'), '.rs');
    if (enabledOutputs.has('java')) clearGeneratedFiles(outputJavaDir, '.java');
    if (enabledOutputs.has('kotlin')) clearGeneratedFiles(outputKotlinDir, '.kt');
    if (enabledOutputs.has('swift')) clearGeneratedFiles(path.join(outputSwiftDir, 'Sources'), '.swift');
    if (enabledOutputs.has('python')) {
      const pythonDirEarly = path.dirname(outputPythonMetadataPath);
      clearGeneratedPythonFiles(pythonDirEarly);
    }

    const parser = new SchemaParser(schemaDir, provider);
    const models = await parser.parse();
    console.log(`📦 Parsed ${models.length} models from schema.`);

    const irDoc = buildSchemaIr(models, provider);
    const irOutputPath = path.join(path.dirname(outputMetadataPath), 'an5-ir.json');
    if (enabledOutputs.has('typescript') && generateMetadata) {
      fs.mkdirSync(path.dirname(irOutputPath), { recursive: true });
      fs.writeFileSync(irOutputPath, JSON.stringify(irDoc, null, 2) + '\n');
      console.log(`✨ Generated versioned IR (v${irDoc.schemaVersion}) in ${irOutputPath}`);
    }

    if (enabledOutputs.has('typescript')) {
      const codeGen = new CodeGenerator(outputTypesDir);
      codeGen.generate(models);
      console.log(`✨ Generated modular types in ${outputTypesDir}`);

      if (generateMetadata) {
        const metadataDir = path.dirname(outputMetadataPath);
        if (!fs.existsSync(metadataDir)) {
          fs.mkdirSync(metadataDir, { recursive: true });
        }
        const metadataGen = new MetadataGenerator(outputMetadataPath);
        metadataGen.generate(models);
        console.log(`✨ Generated metadata in ${outputMetadataPath}`);
      } else {
        console.log('⏭ Skipping metadata (generation.generateMetadata is false)');
      }
    }

    if (enabledOutputs.has('python')) {
      const pythonDir = path.dirname(outputPythonMetadataPath);
      if (!fs.existsSync(pythonDir)) {
        fs.mkdirSync(pythonDir, { recursive: true });
      }
      const pythonGen = new PythonGenerator(outputPythonMetadataPath);
      pythonGen.generate(models);
      console.log(`✨ Generated Python metadata and client models in ${pythonDir}`);
    }

    if (enabledOutputs.has('dotnet')) {
      const dotnetGen = new DotnetGenerator(outputDotnetDir);
      dotnetGen.generate(models);
      console.log(`✨ Generated .NET models in ${outputDotnetDir}`);
    }

    if (enabledOutputs.has('golang')) {
      const golangGen = new GolangGenerator(outputGolangDir);
      golangGen.generate(models);
      console.log(`✨ Generated Golang models in ${outputGolangDir}`);
    }

    if (enabledOutputs.has('rust')) {
      const rustGen = new RustGenerator(outputRustDir);
      rustGen.generate(models);
      console.log(`✨ Generated Rust client in ${outputRustDir}`);
    }

    if (enabledOutputs.has('java')) {
      const javaGen = new JavaGenerator(outputJavaDir);
      javaGen.generate(models);
      console.log(`✨ Generated Java client in ${outputJavaDir}`);
    }

    if (enabledOutputs.has('kotlin')) {
      const kotlinGen = new KotlinGenerator(outputKotlinDir);
      kotlinGen.generate(models);
      console.log(`✨ Generated Kotlin client in ${outputKotlinDir}`);
    }

    if (enabledOutputs.has('swift')) {
      const swiftGen = new SwiftGenerator(outputSwiftDir);
      swiftGen.generate(models);
      console.log(`✨ Generated Swift client in ${outputSwiftDir}`);
    }

    console.log('✅ ORM generation completed successfully.');
  } catch (error) {
    // Print every bad field type with its provider, instead of the parser's
    // nested error object.
    if (error instanceof FieldTypeError) {
      console.error(`❌ ${error.message}:`);
      console.error(formatIssues(error.issues));
      process.exit(1);
    }
    console.error('❌ ORM generation failed:', error);
    process.exit(1);
  }
}

main();
