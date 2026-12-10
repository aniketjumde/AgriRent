from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('api', '0031_remove_operatorjobassignment_uniq_active_operator_assignment_booking_and_more')]
    operations = [migrations.AddField(model_name='operatorprofile', name='photo_url', field=models.URLField(blank=True, default='', max_length=500))]
