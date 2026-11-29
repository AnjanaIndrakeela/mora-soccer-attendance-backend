/**
 * Session attendance Forms integration.
 * Deploy as a web app owned by the team account; only the backend should call doPost.
 */
const CLOSE_AFTER_MINUTES = 15;
const INDEX_TITLE = "Index number";
const PRESENCE_TITLE = "Present / absent";
const NOTE_TITLE = "Special note";

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || "{}");
    const properties = PropertiesService.getScriptProperties();
    if (!body.secret || body.secret !== properties.getProperty("SHARED_SECRET")) return json({ ok: false, error: "Unauthorized" });
    if (body.webhookUrl) properties.setProperty("BACKEND_WEBHOOK_URL", body.webhookUrl);
    if (body.action === "create") return createSessionForm(body);
    if (body.action === "open") return openSessionForm(body.formId);
    if (body.action === "reschedule") return rescheduleSessionForm(body);
    if (body.action === "close") return closeSessionForm(body.formId);
    return json({ ok: false, error: "Unknown action" });
  } catch (error) {
    return json({ ok: false, error: String(error) });
  }
}

function createSessionForm(body) {
  const titleTime = Utilities.formatDate(new Date(body.startTime), Session.getScriptTimeZone(), "EEE, d MMM yyyy HH:mm");
  const form = FormApp.create("Mora Football attendance - " + titleTime);
  form.setDescription("Enter the roster index number, attendance status and any special note.");
  form.addTextItem().setTitle(INDEX_TITLE).setRequired(true);
  form.addListItem().setTitle(PRESENCE_TITLE).setChoiceValues(["Present", "Absent"]).setRequired(true);
  form.addParagraphTextItem().setTitle(NOTE_TITLE).setRequired(false);
  form.setPublished(true);
  form.setAcceptingResponses(false);
  ScriptApp.newTrigger("onAttendanceFormSubmit").forForm(form).onFormSubmit().create();

  const scriptUrl = PropertiesService.getScriptProperties().getProperty("BACKEND_WEBHOOK_URL");
  if (!scriptUrl) throw new Error("Set BACKEND_WEBHOOK_URL in Script Properties before creating forms");
  PropertiesService.getScriptProperties().setProperty("webhook:" + form.getId(), scriptUrl);
  scheduleForm(form.getId(), new Date(body.startTime), new Date(body.endTime));
  return json({ ok: true, formId: form.getId(), responderUrl: form.getPublishedUrl() });
}

/** Run once from the Apps Script editor to grant Forms, triggers, Drive and URL Fetch permissions. */
function authorizeAttendanceForms() {
  const form = FormApp.create("Temporary attendance integration authorization");
  const trigger = ScriptApp.newTrigger("onAttendanceFormSubmit").forForm(form).onFormSubmit().create();
  ScriptApp.deleteTrigger(trigger);
  DriveApp.getFileById(form.getId()).setTrashed(true);
  UrlFetchApp.getRequest("https://example.com");
}

function rescheduleSessionForm(body) {
  const form = FormApp.openById(body.formId);
  removeTriggersForForm(body.formId);
  scheduleForm(form.getId(), new Date(body.startTime), new Date(body.endTime));
  return json({ ok: true });
}

function scheduleForm(formId, startTime, endTime) {
  const form = FormApp.openById(formId);
  const now = new Date();
  const closesAt = new Date(endTime.getTime() + CLOSE_AFTER_MINUTES * 60 * 1000);
  form.setAcceptingResponses(false);
  if (closesAt > now) addTrigger("closeSessionFormTrigger", closesAt, formId, "close");
}

function addTrigger(handler, at, formId, action) {
  const trigger = ScriptApp.newTrigger(handler).timeBased().at(at).create();
  PropertiesService.getScriptProperties().setProperty("trigger:" + trigger.getUniqueId(), formId + ":" + action);
}

function closeSessionFormTrigger(e) {
  const formId = triggerFormId(e, "close");
  if (formId) FormApp.openById(formId).setAcceptingResponses(false);
  removeCurrentTrigger(e);
}

function openSessionForm(formId) {
  FormApp.openById(formId).setAcceptingResponses(true);
  return json({ ok: true });
}

function triggerFormId(e, action) {
  const key = "trigger:" + e.triggerUid;
  const stored = PropertiesService.getScriptProperties().getProperty(key) || "";
  return stored.endsWith(":" + action) ? stored.slice(0, -(action.length + 1)) : "";
}

function removeCurrentTrigger(e) {
  const key = "trigger:" + e.triggerUid;
  PropertiesService.getScriptProperties().deleteProperty(key);
  ScriptApp.getProjectTriggers().filter(t => t.getUniqueId() === e.triggerUid).forEach(t => ScriptApp.deleteTrigger(t));
}

function removeTriggersForForm(formId) {
  const properties = PropertiesService.getScriptProperties();
  ScriptApp.getProjectTriggers().forEach(trigger => {
    const key = "trigger:" + trigger.getUniqueId();
    const stored = properties.getProperty(key) || "";
    if (stored.startsWith(formId + ":")) {
      ScriptApp.deleteTrigger(trigger);
      properties.deleteProperty(key);
    }
  });
}

function closeSessionForm(formId) {
  if (formId) {
    FormApp.openById(formId).setAcceptingResponses(false);
    removeTriggersForForm(formId);
  }
  return json({ ok: true });
}

function onAttendanceFormSubmit(e) {
  const formId = e.source.getId();
  const properties = PropertiesService.getScriptProperties();
  const webhookUrl = properties.getProperty("webhook:" + formId);
  if (!webhookUrl) throw new Error("No attendance webhook registered for form " + formId);

  const answers = {};
  e.response.getItemResponses().forEach(itemResponse => {
    answers[itemResponse.getItem().getTitle()] = itemResponse.getResponse();
  });
  const payload = {
    formId: formId,
    responseId: e.response.getId(),
    indexNo: String(answers[INDEX_TITLE] || "").trim(),
    presence: String(answers[PRESENCE_TITLE] || ""),
    specialNote: String(answers[NOTE_TITLE] || ""),
    submittedAt: e.response.getTimestamp().toISOString()
  };
  const result = UrlFetchApp.fetch(webhookUrl, {
    method: "post",
    contentType: "application/json",
    headers: { "X-Google-Forms-Secret": properties.getProperty("SHARED_SECRET") },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  if (result.getResponseCode() < 200 || result.getResponseCode() >= 300) {
    throw new Error("Attendance import failed: " + result.getContentText());
  }
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
