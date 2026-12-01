const { google } = require('googleapis');

let sheetsClient = null;

async function initializeGoogleSheets() {
  if (sheetsClient) return sheetsClient;

  try {
    const credentialsBase64 = process.env.GOOGLE_CREDENTIALS_BASE64;
    
    if (!credentialsBase64) {
      console.warn('⚠️  GOOGLE_CREDENTIALS_BASE64 not set');
      return null;
    }

    const credentials = JSON.parse(
      Buffer.from(credentialsBase64, 'base64').toString('utf-8')
    );

    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    const authClient = await auth.getClient();
    sheetsClient = google.sheets({ version: 'v4', auth: authClient });
    
    console.log('✅ Google Sheets API initialized');
    return sheetsClient;
  } catch (error) {
    console.error('❌ Error initializing Google Sheets:', error.message);
    return null;
  }
}

async function getAllApplications() {
  const sheets = await initializeGoogleSheets();
  if (!sheets) {
    throw new Error('Google Sheets not initialized');
  }

  const spreadsheetId = process.env.SPREADSHEET_ID;
  const sheetName = process.env.SHEET_NAME || 'Form Responses 1';

  try {
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${sheetName}!A:Z`,
    });

    const rows = response.data.values || [];
    
    if (rows.length === 0) {
      return [];
    }

    const headers = rows[0];
    const applications = [];

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const application = {
        rowIndex: i + 1,
        rowNumber: i,
      };

      headers.forEach((header, index) => {
        application[header] = row[index] || '';
      });

      applications.push(application);
    }

    return applications;
  } catch (error) {
    console.error('Error fetching applications:', error);
    throw error;
  }
}

async function updateApplicationField(rowIndex, fieldName, value) {
  await updateApplicationFields(rowIndex, [{ fieldName, value }]);
  return true;
}

async function updateApplicationFields(rowIndex, updates) {
  const sheets = await initializeGoogleSheets();
  if (!sheets) {
    throw new Error('Google Sheets not initialized');
  }

  const spreadsheetId = process.env.SPREADSHEET_ID;
  const sheetName = process.env.SHEET_NAME || 'Form Responses 1';

  try {
    // Get headers to find column index
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${sheetName}!1:1`,
    });

    const headers = [...(response.data.values?.[0] || [])];
    const normalize = value => String(value).toLowerCase().replace(/[^a-z]/g, '');
    const data = [];

    for (const { fieldName, value } of updates) {
      let columnIndex = headers.indexOf(fieldName);

      if (columnIndex === -1) {
        const normalizedField = normalize(fieldName);
        columnIndex = headers.findIndex(header => normalize(header) === normalizedField);
      }

      if (columnIndex === -1 && /status/i.test(fieldName)) {
        columnIndex = headers.findIndex(header => /status/i.test(header));
      }

      if (columnIndex === -1) {
        if (!/status/i.test(fieldName)) {
          throw new Error(`Column "${fieldName}" not found`);
        }

        columnIndex = headers.length;
        headers.push(fieldName);
        data.push({
          range: `${sheetName}!${numberToColumnLetter(columnIndex)}1`,
          values: [[fieldName]],
        });
      }

      const columnLetter = numberToColumnLetter(columnIndex);
      data.push({
        range: `${sheetName}!${columnLetter}${rowIndex}`,
        values: [[value]],
      });
    }

    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: 'RAW',
        data,
      },
    });

    return true;
  } catch (error) {
    console.error('Error updating field:', error);
    throw error;
  }
}

function numberToColumnLetter(num) {
  let letter = '';
  while (num >= 0) {
    letter = String.fromCharCode((num % 26) + 65) + letter;
    num = Math.floor(num / 26) - 1;
  }
  return letter;
}

async function updateRowColor(rowIndex, status) {
  const sheets = await initializeGoogleSheets();
  if (!sheets) {
    throw new Error('Google Sheets not initialized');
  }

  const spreadsheetId = process.env.SPREADSHEET_ID;
  const sheetName = process.env.SHEET_NAME || 'Form Responses 1';

  try {
    // Get the sheet ID
    const spreadsheet = await sheets.spreadsheets.get({
      spreadsheetId,
    });
    
    const sheet = spreadsheet.data.sheets.find(
      s => s.properties.title === sheetName
    );
    
    if (!sheet) {
      throw new Error(`Sheet "${sheetName}" not found`);
    }
    
    const sheetId = sheet.properties.sheetId;
    
    // Define colors based on status/action
    let color;
    if (status === 'For Resubmission') {
      // Dark green 2 (reviewer)
      color = { red: 0.42, green: 0.66, blue: 0.31 };
    } else if (status === 'Approved') {
      // Dark blue 2 (reviewer)
      color = { red: 0.26, green: 0.52, blue: 0.96 };
    } else if (status === 'resubmission') {
      // #fbbc04 (RERC Head)
      color = { red: 0.98, green: 0.74, blue: 0.02 };
    } else if (status === 'approved') {
      // #ea4335 (RERC Head)
      color = { red: 0.92, green: 0.26, blue: 0.21 };
    } else {
      // Default white
      color = { red: 1, green: 1, blue: 1 };
    }
    
    // Update row color using batchUpdate
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [
          {
            repeatCell: {
              range: {
                sheetId: sheetId,
                startRowIndex: rowIndex - 1,
                endRowIndex: rowIndex,
              },
              cell: {
                userEnteredFormat: {
                  backgroundColor: color,
                },
              },
              fields: 'userEnteredFormat.backgroundColor',
            },
          },
        ],
      },
    });
    
    return true;
  } catch (error) {
    console.error('Error updating row color:', error);
    throw error;
  }
}

module.exports = { getAllApplications, updateApplicationField, updateApplicationFields, updateRowColor };
