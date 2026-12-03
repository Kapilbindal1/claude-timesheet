export const CLIENT = {
  id: process.env.TIMESHEET_GOOGLE_CLIENT_ID || "423181850856-vqtpbvlfh4r418td2r4nhp3grcmspa6h.apps.googleusercontent.com",
  secret: process.env.TIMESHEET_GOOGLE_CLIENT_SECRET || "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",
};

export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const APP_PROPERTY = { key: 'timesheetApp', value: process.env.TIMESHEET_APP_TAG || 'claude-timesheet' };
