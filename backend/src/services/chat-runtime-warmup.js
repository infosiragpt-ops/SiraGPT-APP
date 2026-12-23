'use strict';

// Run only in the serving process. Each compiler populates its own existing
// cache, so requests still validate their inputs and can retry a failed build.
// The API supplies its loaded usage service to avoid initializing a DB client.
function warmChatRuntime(usageService) {
  const failures = [];
  function warm(component, compile) {
    try { compile(); } catch { failures.push(component); }
  }

  warm('task_contract', () => require('./agents/universal-task-contract').warmTaskContractValidator());
  warm('enterprise_graph', () => require('./agents/enterprise-agentic-runtime').warmEnterpriseGraphValidator());
  warm('enterprise_tool', () => require('./agents/enterprise-agentic-runtime').warmEnterpriseToolValidator());
  warm('tool_manifest', () => require('./agents/tool-manifest').warmManifestValidator());
  warm('cira_task', () => require('./agents/cira-cognitive-task-envelope').warmCiraTaskValidator());
  warm('text_encoder', () => usageService.warmDefaultTextEncoder());
  return failures;
}

module.exports = { warmChatRuntime };
