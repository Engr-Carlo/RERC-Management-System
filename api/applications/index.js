const { sql } = require('../_lib/db');
const { getAllApplications, updateApplicationField, updateApplicationFields, updateRowColor } = require('../_lib/googleSheets');
const { authenticateToken } = require('../_lib/auth');

module.exports = async (req, res) => {
  // Handle CORS
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
  );

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  const authResult = authenticateToken(req);
  if (authResult.error) {
    return res.status(authResult.status).json({ error: authResult.error });
  }

  try {
    // GET single application by rowIndex
    if (req.method === 'GET' && req.query.rowIndex) {
      const applications = await getAllApplications();
      const application = applications.find(app => String(app.rowIndex) === String(req.query.rowIndex));
      
      if (!application) {
        return res.status(404).json({ error: 'Application not found' });
      }
      
      return res.status(200).json(application);
    }

    // GET application history
    if (req.method === 'GET' && req.query.history === 'true' && req.query.rowIndex) {
      const logs = await sql`
        SELECT * FROM audit_logs 
        WHERE application_row = ${req.query.rowIndex}
        ORDER BY timestamp DESC
      `;
      return res.status(200).json(logs);
    }

    // PATCH - Update application field
    if (req.method === 'PATCH' && req.query.rowIndex) {
      // Handle RERC Head status update
      if (req.query.statusUpdate === 'true') {
        const { statusText, action } = req.body;
        
        if (!statusText || !action) {
          return res.status(400).json({ error: 'Status text and action are required' });
        }

        // Get current application
        const applications = await getAllApplications();
        const application = applications.find(app => String(app.rowIndex) === String(req.query.rowIndex));
        
        if (!application) {
          return res.status(404).json({ error: 'Application not found' });
        }

        const oldStatus = application['Research Ethics Clearance Application Status'] || '';
        
        // Update Google Sheet status
        await updateApplicationField(req.query.rowIndex, 'Research Ethics Clearance Application Status', statusText);

        // Row formatting is a best-effort enhancement. A Sheets formatting
        // failure must not turn a successful status update into a 500 response.
        try {
          await updateRowColor(req.query.rowIndex, action);
        } catch (colorError) {
          console.error('Row color update failed after status update:', colorError);
        }

        try {
          await sql`
            INSERT INTO audit_logs (user_id, username, action, application_row, application_title, field_name, old_value, new_value)
            VALUES (
              ${authResult.user.userId},
              ${authResult.user.username},
              'update',
              ${req.query.rowIndex},
              ${application['APPROVED RESEARCH TITLE'] || 'N/A'},
              ${'Research Ethics Clearance Application Status'},
              ${oldStatus},
              ${statusText}
            )
          `;
        } catch (auditError) {
          console.error('Audit log failed after status update:', auditError);
        }

        return res.status(200).json({ message: 'Status updated successfully' });
      }
      
      // Handle regular field update
      const { fieldName, value, updates } = req.body;

      if (!fieldName && !Array.isArray(updates)) {
        return res.status(400).json({ error: 'Field name or updates are required' });
      }

      // Get current application to get old value
      const applications = await getAllApplications();
      const application = applications.find(app => String(app.rowIndex) === String(req.query.rowIndex));

      if (!application) {
        return res.status(404).json({ error: 'Application not found' });
      }

      const statusFieldName = Object.keys(application).find(key => {
        const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
        return normalized.includes('clearanceapplicationstatus') || normalized === 'status';
      });

      if (Array.isArray(updates)) {
        if (updates.length === 0 || updates.some(update => !update?.fieldName || update.value === undefined)) {
          return res.status(400).json({ error: 'Each update requires a fieldName and value' });
        }

        const resolvedUpdates = updates.map(update => ({
          fieldName: update.fieldName.toLowerCase().includes('status') && statusFieldName
            ? statusFieldName
            : update.fieldName,
          value: update.value,
        }));

        await updateApplicationFields(req.query.rowIndex, resolvedUpdates);

        try {
          await updateRowColor(
            req.query.rowIndex,
            resolvedUpdates.find(update => /status/i.test(update.fieldName))?.value
          );
        } catch (colorError) {
          console.error('Row color update failed after decision update:', colorError);
        }

        for (const update of resolvedUpdates) {
          try {
            await sql`
              INSERT INTO audit_logs (user_id, username, action, application_row, application_title, field_name, old_value, new_value)
              VALUES (
                ${authResult.user.userId},
                ${authResult.user.username},
                'update',
                ${req.query.rowIndex},
                ${application['APPROVED RESEARCH TITLE'] || 'N/A'},
                ${update.fieldName},
                ${application[update.fieldName] || ''},
                ${update.value}
              )
            `;
          } catch (auditError) {
            console.error('Audit log failed after decision update:', auditError);
          }
        }

        return res.status(200).json({ message: 'Application decision updated successfully' });
      }

      const resolvedFieldName = fieldName.toLowerCase().includes('status') && statusFieldName
        ? statusFieldName
        : fieldName;

      const oldValue = application[resolvedFieldName] || application[fieldName] || '';

      // Update Google Sheet
      await updateApplicationField(req.query.rowIndex, resolvedFieldName, value);

      const isStatusUpdate = resolvedFieldName !== fieldName || /status/i.test(resolvedFieldName);
      if (isStatusUpdate && (value === 'For Resubmission' || value === 'Approved')) {
        try {
          await updateRowColor(req.query.rowIndex, value);
        } catch (colorError) {
          console.error('Row color update failed after field update:', colorError);
        }
      }

      // Auditing must not turn a successful Google Sheets update into a failed API response.
      try {
        await sql`
          INSERT INTO audit_logs (user_id, username, action, application_row, application_title, field_name, old_value, new_value)
          VALUES (
            ${authResult.user.userId},
            ${authResult.user.username},
            'update',
            ${req.query.rowIndex},
            ${application['APPROVED RESEARCH TITLE'] || 'N/A'},
            ${resolvedFieldName},
            ${oldValue},
            ${value}
          )
        `;
      } catch (auditError) {
        console.error('Audit log failed after application update:', auditError);
      }

      return res.status(200).json({ message: 'Application updated successfully' });
    }

    // GET all applications (default)
    if (req.method === 'GET') {
      let applications = await getAllApplications();

      // If user is a reviewer (not admin or rerc_head), filter by assigned programs
      if (authResult.user.role === 'reviewer') {
        const assignedPrograms = await sql`
          SELECT program FROM reviewer_programs 
          WHERE user_id = ${authResult.user.userId}
        `;

        const programNames = assignedPrograms.map(p => p.program);

        // If reviewer has no assigned programs, return empty array
        if (programNames.length === 0) {
          return res.status(200).json([]);
        }

        // Filter applications by assigned programs
        applications = applications.filter(app => {
          const appProgram = app['Program'] || app['PROGRAM'] || app['program'] || '';
          return programNames.includes(appProgram.trim());
        });
      }
      // Admin and RERC Head see all applications

      return res.status(200).json(applications);
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error('Error in applications API:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
