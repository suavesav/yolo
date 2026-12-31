#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, ConfigError } from './config.mjs';
import { infoPlist, plistPath } from './infoplist.mjs';
import { FIRST_RELEASE, installedVersion } from '../host/version.mjs';
import { macPublicKey } from '../host/mac-key.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const PRODUCT = 'Yolo';
const TARGET = 'Shell';
const UI_TARGET = 'ShellUITests';
const UI_FOLDER = 'UITests';
export const UI_CONDITION = 'YOLO_UITEST';
const DEPLOYMENT = '17.0';

export function generate(CONFIG, { root = ROOT, project = TARGET, plist = path.basename(plistPath(root)), uiTest = false, quiet = false, key = null } = {}) {
const PROJ = path.join(root, 'Shell', `${project}.xcodeproj`);
const VERSION = installedVersion(root) ?? FIRST_RELEASE;
const TEAM = CONFIG.team;
const BUNDLE_ID = CONFIG.bundleId;

const ID = {
  project: 'A000000000000000000000A1',
  mainGroup: 'A000000000000000000000A2',
  productsGroup: 'A000000000000000000000A3',
  syncGroup: 'A000000000000000000000A4',
  target: 'A000000000000000000000A5',
  appRef: 'A000000000000000000000A6',
  sources: 'A000000000000000000000A7',
  frameworks: 'A000000000000000000000A8',
  resources: 'A000000000000000000000A9',
  projDebug: 'A000000000000000000000B1',
  projRelease: 'A000000000000000000000B2',
  projList: 'A000000000000000000000B3',
  tgtDebug: 'A000000000000000000000B4',
  tgtRelease: 'A000000000000000000000B5',
  tgtList: 'A000000000000000000000B6',
  uiGroup: 'A000000000000000000000C4',
  uiTarget: 'A000000000000000000000C5',
  uiRef: 'A000000000000000000000C6',
  uiSources: 'A000000000000000000000C7',
  uiFrameworks: 'A000000000000000000000C8',
  uiResources: 'A000000000000000000000C9',
  uiDebug: 'A000000000000000000000D4',
  uiRelease: 'A000000000000000000000D5',
  uiList: 'A000000000000000000000D6',
  uiDependency: 'A000000000000000000000D7',
  uiProxy: 'A000000000000000000000D8',
};

const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;

const projectSettings = (release) => `
				ALWAYS_SEARCH_USER_PATHS = NO;
				CLANG_ANALYZER_NONNULL = YES;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				COPY_PHASE_STRIP = NO;
				DEBUG_INFORMATION_FORMAT = ${release ? '"dwarf-with-dsym"' : 'dwarf'};
				ENABLE_STRICT_OBJC_MSGSEND = YES;
				ENABLE_USER_SCRIPT_SANDBOXING = YES;
				GCC_C_LANGUAGE_STANDARD = gnu17;
				GCC_NO_COMMON_BLOCKS = YES;
				IPHONEOS_DEPLOYMENT_TARGET = ${DEPLOYMENT};
				LOCALIZATION_PREFERS_STRING_CATALOGS = YES;
				MTL_ENABLE_DEBUG_INFO = ${release ? 'NO' : 'INCLUDE_SOURCE'};
				MTL_FAST_MATH = YES;
				SDKROOT = iphoneos;
				SWIFT_COMPILATION_MODE = ${release ? 'wholemodule' : 'singlefile'};
				SWIFT_OPTIMIZATION_LEVEL = ${release ? '"-O"' : '"-Onone"'};
${release ? '				VALIDATE_PRODUCT = YES;\n' : '				ENABLE_TESTABILITY = YES;\n				GCC_DYNAMIC_NO_PIC = NO;\n				GCC_OPTIMIZATION_LEVEL = 0;\n				GCC_PREPROCESSOR_DEFINITIONS = (\n					"DEBUG=1",\n					"$(inherited)",\n				);\n				ONLY_ACTIVE_ARCH = YES;\n				SWIFT_ACTIVE_COMPILATION_CONDITIONS = "DEBUG $(inherited)";\n'}`;

const targetSettings = `
				ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
				ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME = AccentColor;
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = ${TEAM};
				GENERATE_INFOPLIST_FILE = YES;
				INFOPLIST_FILE = ${q(plist)};
				INFOPLIST_KEY_NSPhotoLibraryUsageDescription = ${q('Yolo apps read and sort your photos.')};
				INFOPLIST_KEY_NSFaceIDUsageDescription = ${q('Yolo asks before you make changes to Yolo.')};
				INFOPLIST_KEY_NSMicrophoneUsageDescription = ${q('Yolo apps listen to tune instruments and take dictation.')};
				INFOPLIST_KEY_NSSpeechRecognitionUsageDescription = ${q('Yolo apps turn what you say into text.')};
				INFOPLIST_KEY_UIApplicationSceneManifest_Generation = YES;
				INFOPLIST_KEY_UIApplicationSupportsIndirectInputEvents = YES;
				INFOPLIST_KEY_UILaunchScreen_Generation = YES;
				INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone = ${q('UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight')};
				INFOPLIST_KEY_UIViewControllerBasedStatusBarAppearance = YES;
				LD_RUNPATH_SEARCH_PATHS = (
					"$(inherited)",
					"@executable_path/Frameworks",
				);
				MARKETING_VERSION = ${VERSION};
				PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID};
				PRODUCT_NAME = ${PRODUCT};
				SWIFT_EMIT_LOC_STRINGS = YES;
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = 1;
${uiTest ? `				SWIFT_ACTIVE_COMPILATION_CONDITIONS = "${UI_CONDITION} $(inherited)";
` : ''}`;

const uiSettings = `
				CODE_SIGN_STYLE = Automatic;
				CURRENT_PROJECT_VERSION = 1;
				DEVELOPMENT_TEAM = ${TEAM};
				GENERATE_INFOPLIST_FILE = YES;
				MARKETING_VERSION = ${VERSION};
				PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE_ID}.uitests;
				PRODUCT_NAME = ${UI_TARGET};
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = 1;
				TEST_TARGET_NAME = ${TARGET};
`;

const pbxproj = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 77;
	objects = {

${uiTest ? `/* Begin PBXContainerItemProxy section */
		${ID.uiProxy} /* PBXContainerItemProxy */ = {
			isa = PBXContainerItemProxy;
			containerPortal = ${ID.project} /* Project object */;
			proxyType = 1;
			remoteGlobalIDString = ${ID.target};
			remoteInfo = ${TARGET};
		};
/* End PBXContainerItemProxy section */

` : ''}/* Begin PBXFileReference section */
		${ID.appRef} /* ${PRODUCT}.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = ${PRODUCT}.app; sourceTree = BUILT_PRODUCTS_DIR; };
${uiTest ? `		${ID.uiRef} /* ${UI_TARGET}.xctest */ = {isa = PBXFileReference; explicitFileType = wrapper.cfbundle; includeInIndex = 0; path = ${UI_TARGET}.xctest; sourceTree = BUILT_PRODUCTS_DIR; };
` : ''}/* End PBXFileReference section */

/* Begin PBXFileSystemSynchronizedRootGroup section */
		${ID.syncGroup} /* ${TARGET} */ = {isa = PBXFileSystemSynchronizedRootGroup; path = ${TARGET}; sourceTree = "<group>"; };
${uiTest ? `		${ID.uiGroup} /* ${UI_FOLDER} */ = {isa = PBXFileSystemSynchronizedRootGroup; path = ${UI_FOLDER}; sourceTree = "<group>"; };
` : ''}/* End PBXFileSystemSynchronizedRootGroup section */

/* Begin PBXFrameworksBuildPhase section */
		${ID.frameworks} /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
${uiTest ? `		${ID.uiFrameworks} /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
` : ''}/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		${ID.mainGroup} = {
			isa = PBXGroup;
			children = (
				${ID.syncGroup} /* ${TARGET} */,
${uiTest ? `				${ID.uiGroup} /* ${UI_FOLDER} */,
` : ''}				${ID.productsGroup} /* Products */,
			);
			sourceTree = "<group>";
		};
		${ID.productsGroup} /* Products */ = {
			isa = PBXGroup;
			children = (
				${ID.appRef} /* ${PRODUCT}.app */,
${uiTest ? `				${ID.uiRef} /* ${UI_TARGET}.xctest */,
` : ''}			);
			name = Products;
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		${ID.target} /* ${TARGET} */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${ID.tgtList} /* Build configuration list for PBXNativeTarget "${TARGET}" */;
			buildPhases = (
				${ID.sources} /* Sources */,
				${ID.frameworks} /* Frameworks */,
				${ID.resources} /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			fileSystemSynchronizedGroups = (
				${ID.syncGroup} /* ${TARGET} */,
			);
			name = ${TARGET};
			packageProductDependencies = (
			);
			productName = ${TARGET};
			productReference = ${ID.appRef} /* ${PRODUCT}.app */;
			productType = "com.apple.product-type.application";
		};
${uiTest ? `		${ID.uiTarget} /* ${UI_TARGET} */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${ID.uiList} /* Build configuration list for PBXNativeTarget "${UI_TARGET}" */;
			buildPhases = (
				${ID.uiSources} /* Sources */,
				${ID.uiFrameworks} /* Frameworks */,
				${ID.uiResources} /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
				${ID.uiDependency} /* PBXTargetDependency */,
			);
			fileSystemSynchronizedGroups = (
				${ID.uiGroup} /* ${UI_FOLDER} */,
			);
			name = ${UI_TARGET};
			packageProductDependencies = (
			);
			productName = ${UI_TARGET};
			productReference = ${ID.uiRef} /* ${UI_TARGET}.xctest */;
			productType = "com.apple.product-type.bundle.ui-testing";
		};
` : ''}/* End PBXNativeTarget section */

/* Begin PBXProject section */
		${ID.project} /* Project object */ = {
			isa = PBXProject;
			attributes = {
				BuildIndependentTargetsInParallel = 1;
				LastSwiftUpdateCheck = 2600;
				LastUpgradeCheck = 2600;
				TargetAttributes = {
					${ID.target} = {
						CreatedOnToolsVersion = 26.0;
					};
${uiTest ? `					${ID.uiTarget} = {
						CreatedOnToolsVersion = 26.0;
						TestTargetID = ${ID.target};
					};
` : ''}				};
			};
			buildConfigurationList = ${ID.projList} /* Build configuration list for PBXProject "${TARGET}" */;
			developmentRegion = en;
			hasScannedForEncodings = 0;
			knownRegions = (
				en,
				Base,
			);
			mainGroup = ${ID.mainGroup};
			minimizedProjectReferenceProxies = 1;
			preferredProjectObjectVersion = 77;
			productRefGroup = ${ID.productsGroup} /* Products */;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				${ID.target} /* ${TARGET} */,
${uiTest ? `				${ID.uiTarget} /* ${UI_TARGET} */,
` : ''}			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		${ID.resources} /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
${uiTest ? `		${ID.uiResources} /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
` : ''}/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		${ID.sources} /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
${uiTest ? `		${ID.uiSources} /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
` : ''}/* End PBXSourcesBuildPhase section */
${uiTest ? `
/* Begin PBXTargetDependency section */
		${ID.uiDependency} /* PBXTargetDependency */ = {
			isa = PBXTargetDependency;
			target = ${ID.target} /* ${TARGET} */;
			targetProxy = ${ID.uiProxy} /* PBXContainerItemProxy */;
		};
/* End PBXTargetDependency section */
` : ''}
/* Begin XCBuildConfiguration section */
		${ID.projDebug} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {${projectSettings(false)}			};
			name = Debug;
		};
		${ID.projRelease} /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {${projectSettings(true)}			};
			name = Release;
		};
		${ID.tgtDebug} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {${targetSettings}			};
			name = Debug;
		};
		${ID.tgtRelease} /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {${targetSettings}			};
			name = Release;
		};
${uiTest ? `		${ID.uiDebug} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {${uiSettings}			};
			name = Debug;
		};
` : ''}${uiTest ? `		${ID.uiRelease} /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {${uiSettings}			};
			name = Release;
		};
` : ''}/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		${ID.projList} /* Build configuration list for PBXProject "${TARGET}" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.projDebug} /* Debug */,
				${ID.projRelease} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
		${ID.tgtList} /* Build configuration list for PBXNativeTarget "${TARGET}" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.tgtDebug} /* Debug */,
				${ID.tgtRelease} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
${uiTest ? `		${ID.uiList} /* Build configuration list for PBXNativeTarget "${UI_TARGET}" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.uiDebug} /* Debug */,
				${ID.uiRelease} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
` : ''}/* End XCConfigurationList section */
	};
	rootObject = ${ID.project} /* Project object */;
}
`;

const scheme = `<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion = "2600" version = "1.7">
   <BuildAction parallelizeBuildables = "YES" buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry buildForTesting = "YES" buildForRunning = "YES" buildForProfiling = "YES" buildForArchiving = "YES" buildForAnalyzing = "YES">
            <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "${ID.target}" BuildableName = "${PRODUCT}.app" BlueprintName = "${TARGET}" ReferencedContainer = "container:${project}.xcodeproj"/>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <LaunchAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" launchStyle = "0" useCustomWorkingDirectory = "NO" ignoresPersistentStateOnLaunch = "NO" debugDocumentVersioning = "YES" debugServiceExtension = "internal" allowLocationSimulation = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "${ID.target}" BuildableName = "${PRODUCT}.app" BlueprintName = "${TARGET}" ReferencedContainer = "container:${project}.xcodeproj"/>
      </BuildableProductRunnable>
   </LaunchAction>
${uiTest ? `   <TestAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference skipped = "NO">
            <BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "${ID.uiTarget}" BuildableName = "${UI_TARGET}.xctest" BlueprintName = "${UI_TARGET}" ReferencedContainer = "container:${project}.xcodeproj"/>
         </TestableReference>
      </Testables>
   </TestAction>
` : ''}   <ArchiveAction buildConfiguration = "Release" revealArchiveInOrganizer = "YES"/>
</Scheme>
`;

const workspace = `<?xml version="1.0" encoding="UTF-8"?>
<Workspace version = "1.0">
   <FileRef location = "self:">
   </FileRef>
</Workspace>
`;

const plistFile = path.join(root, 'Shell', plist);
fs.mkdirSync(path.join(PROJ, 'xcshareddata', 'xcschemes'), { recursive: true });
fs.mkdirSync(path.join(PROJ, 'project.xcworkspace'), { recursive: true });
fs.writeFileSync(path.join(PROJ, 'project.pbxproj'), pbxproj);
fs.writeFileSync(path.join(PROJ, 'xcshareddata', 'xcschemes', `${TARGET}.xcscheme`), scheme);
fs.writeFileSync(path.join(PROJ, 'project.xcworkspace', 'contents.xcworkspacedata'), workspace);
if (!quiet) console.log(`wrote ${path.relative(root, PROJ)}`);
fs.writeFileSync(plistFile, infoPlist(CONFIG.server, key));
if (!quiet) console.log(`wrote ${path.relative(root, plistFile)}`);
return { project: PROJ, plist: plistFile, scheme: TARGET };
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  let key = null;
  try { key = macPublicKey(); } catch (e) { console.error(`Mac key: ${e.message}`); }
  if (!key) console.error('no Mac key read, so this project makes an app that connects to nothing; npm run install-phone puts the key in');
  try { generate(readConfig(ROOT), { key }); } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}
