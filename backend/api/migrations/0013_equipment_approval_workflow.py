from django.db import migrations, models


def backfill_equipment_approval_status(apps, schema_editor):
    Equipment = apps.get_model('api', 'Equipment')
    database = schema_editor.connection.alias
    Equipment.objects.using(database).filter(is_verified=True).update(approval_status='Approved')
    Equipment.objects.using(database).filter(is_verified=False).update(approval_status='Pending')


class Migration(migrations.Migration):
    dependencies = [
        ('api', '0012_invalidate_local_payment_simulations'),
    ]

    operations = [
        migrations.AddField(
            model_name='equipment',
            name='approval_status',
            field=models.CharField(
                choices=[('Pending', 'Pending'), ('Approved', 'Approved'), ('Rejected', 'Rejected')],
                default='Pending',
                max_length=20,
            ),
        ),
        migrations.AddField(
            model_name='equipment',
            name='rejection_reason',
            field=models.TextField(blank=True, default=''),
        ),
        migrations.RunPython(backfill_equipment_approval_status, migrations.RunPython.noop),
    ]
